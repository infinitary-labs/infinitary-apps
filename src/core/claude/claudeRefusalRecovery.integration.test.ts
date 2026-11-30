import { join } from "node:path";
import type { AuthNotice, AuthPromptView } from "@shared/providers";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerText,
  type StubApi,
  startStubApi,
  writeAnthropicError,
} from "../../../tests/helpers/anthropicDialect";
import {
  type ClaudeSeatBox,
  claudeSeatBox,
  seatBoxesFlushed,
} from "../../../tests/helpers/claudeSeatHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import { type AccountBackend, statusFromHealth } from "../accounts/accountBackend";
import type { CredentialHealth, CredentialStamp } from "../accounts/credentialHealth";
import { AccountVault } from "../pi/accountVault";
import type { AuthInteractionBridge } from "../pi/piAuth";
import type { ModelSession, SessionEvent } from "../session/session";
import { claudeAvailableModels } from "./claudeModels";
import { resetStoreLeasesForTest } from "./claudeStoreLease";

/**
 * A Claude login the provider refused once does not stay refused after the
 * captain signs in again (docs/quota.md, "A refusal and the sign-in it was
 * about"): the REAL boxed client against a stub of the Anthropic API that
 * answers 403 `oauth_org_not_allowed`, the REAL account vault holding the
 * cut-off, and the seat's own wiring between them - the failed turn's cut-off
 * goes to `noteCutOff` as the services do, a clean turn goes to
 * `noteServed`. No credential is read, no sign-in starts, nothing is billed.
 *
 * The observed defect: a login that worked in the plain client was marked
 * refused seconds after sign-in, the app then withheld every Claude request,
 * and signing in again as the same account did not clear it.
 */
vi.setConfig({ testTimeout: 20_000 });

const MODEL = "claude-opus-5-5";
const PERMISSION_ERROR = {
  type: "permission_error",
  message: "OAuth authentication is currently not allowed for this organization.",
};

let api: StubApi;
beforeEach(async () => {
  api = await startStubApi(() => true);
});
afterEach(async () => {
  try {
    await seatBoxesFlushed();
  } finally {
    await api.close();
  }
  expect(api.openRequests()).toBe(0);
  resetStoreLeasesForTest();
});

function bridge(): AuthInteractionBridge {
  const notices: AuthNotice[] = [];
  const prompts: AuthPromptView[] = [];
  return {
    prompt: async (prompt) => {
      prompts.push(prompt);
      return "answer";
    },
    notify: (notice) => {
      notices.push(notice);
    },
    openExternal: async () => {},
  };
}

/** The app's vault over a Claude whose login the test can read and rewrite. */
async function vaultOver() {
  const facts: { health: CredentialHealth; stamp: CredentialStamp } = {
    health: { state: "healthy", authType: "oauth" },
    stamp: { login: "login-a", written: "file:1", client: "2.1.234" },
  };
  const backend: AccountBackend = {
    id: "claude",
    authTypes: () => ["oauth"],
    login: async () => {},
    logout: async () => undefined,
    health: async () => ({ ...facts.health, stamp: { ...facts.stamp } }),
    renew: async () => ({ outcome: "renewed" }),
    status: async () => statusFromHealth(facts.health),
    binding: () => ({ via: "default-login" }),
  };
  const vault = AccountVault.create(
    { accountsDir: join(scratchDir("infinitary-refusal-vault-"), "accounts") },
    {
      backends: [backend],
      modelsForAccount: ({ providerId }) =>
        providerId === CLAUDE_PROVIDER_ID ? claudeAvailableModels() : [],
    },
  );
  const account = await vault.add(CLAUDE_PROVIDER_ID, "oauth", bridge());
  return { vault, id: account.id, facts };
}

/** A seat turn on the boxed client, its failed turn handed to the vault the way the services do. */
async function turn(box: ClaudeSeatBox, accountId: string, vault: AccountVault, text: string) {
  const session = await box.factory(
    seatSpec({
      cwd: box.cwd,
      sessionsDir: join(box.home, "firstmate", "sessions"),
      binding: { backend: "claude", accountId },
      model: { provider: "anthropic-claude", id: MODEL },
      tools: [],
      instructions: { text: "Answer in one line.", sha: "sha-instructions" },
    }),
  );
  const events: SessionEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
    if (event.type === "turn_failed" && event.cutOff) vault.noteCutOff(accountId, event.cutOff);
  });
  const prompted = session.prompt(text);
  return { session, events, prompted };
}

async function finish(session: ModelSession): Promise<void> {
  session.dispose();
  await session.closed();
}

describe("a refusal and the sign-in it was about", () => {
  it("holds a refusal with what the provider said, and a sign-in again ends it so requests flow", async () => {
    const served: { accountId: string; startedAt: number | undefined }[] = [];
    const { vault, id } = await vaultOver();
    // Wire what the services wire: a clean turn tells the vault.
    const wired = claudeSeatBox(api, undefined, {
      onServed: (accountId, startedAt) => {
        served.push({ accountId, startedAt });
        vault.noteServed(accountId, startedAt);
      },
    });

    api.answer((_request, res) => writeAnthropicError(res, 403, PERMISSION_ERROR));
    const refused = await turn(wired, id, vault, "hello");
    await refused.prompted;
    await finish(refused.session);
    const failure = refused.events.find((event) => event.type === "turn_failed");
    expect(failure).toMatchObject({
      cutOff: {
        class: "refused",
        evidence: {
          error: "oauth_org_not_allowed",
          status: 403,
          resumed: false,
          sessionId: refused.session.sessionId,
        },
      },
    });
    // The client's own version, and when the turn began, ride with it.
    const evidence = failure && "cutOff" in failure ? failure.cutOff?.evidence : undefined;
    expect(typeof evidence?.clientVersion).toBe("string");
    expect(typeof evidence?.turnStartedAt).toBe("number");

    // The account is withheld, with the reason on the account's view.
    expect(vault.servesSync(id)).toBe(false);
    expect(vault.availableModels()).toEqual([]);
    expect((await vault.views())[0]?.cutOff).toMatchObject({
      class: "refused",
      evidence: { error: "oauth_org_not_allowed", status: 403 },
    });

    // The captain signs in again as the same account: the same login digest.
    await vault.signIn(id, bridge());
    expect(vault.servesSync(id)).toBe(true);
    expect(vault.availableModels()).toEqual(claudeAvailableModels());

    // Requests flow again: the provider answers, the turn ends clean, and
    // the vault hears the account was served.
    api.answer((request, res) => answerText(request, res, "Aye."));
    const before = api.requests.length;
    const clean = await turn(wired, id, vault, "hello again");
    await clean.prompted;
    await finish(clean.session);
    expect(api.requests.length).toBeGreaterThan(before);
    expect(clean.events.some((event) => event.type === "turn_failed")).toBe(false);
    expect(served).toEqual([{ accountId: id, startedAt: expect.any(Number) }]);
    expect(vault.servesSync(id)).toBe(true);
  });

  it("ignores a refusal from a turn that began before the sign-in and failed after it", async () => {
    const wiredServed: string[] = [];
    const { vault, id } = await vaultOver();
    const wired = claudeSeatBox(api, undefined, {
      onServed: (accountId, startedAt) => {
        wiredServed.push(accountId);
        vault.noteServed(accountId, startedAt);
      },
    });

    // The turn is in flight, the provider holding its answer, when the
    // captain signs in; the provider then refuses the credential the turn
    // began with.
    let refuse: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    api.answer((_request, res) => {
      void held.then(() => writeAnthropicError(res, 403, PERMISSION_ERROR));
    });
    const arrived = api.nextRequest();
    const inFlight = await turn(wired, id, vault, "start the work");
    await arrived;
    // The client's launch and the sign-in cannot share a millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await vault.signIn(id, bridge());
    refuse?.();
    await inFlight.prompted;
    await finish(inFlight.session);

    const failure = inFlight.events.find((event) => event.type === "turn_failed");
    expect(failure).toMatchObject({ cutOff: { class: "refused" } });
    // The refusal was about the login the captain just replaced: it is not held.
    expect(vault.servesSync(id)).toBe(true);
    expect(vault.availableModels()).toEqual(claudeAvailableModels());
    expect((await vault.views())[0]?.cutOff).toBeUndefined();

    // A request that begins after the sign-in and is refused is held.
    api.answer((_request, res) => writeAnthropicError(res, 403, PERMISSION_ERROR));
    const later = await turn(wired, id, vault, "try again");
    await later.prompted;
    await finish(later.session);
    expect(vault.servesSync(id)).toBe(false);
    expect(wiredServed).toEqual([]);
  });
});
