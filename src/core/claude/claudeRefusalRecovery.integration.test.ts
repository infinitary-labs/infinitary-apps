import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerText,
  type StubApi,
  startStubApi,
  writeAnthropicError,
} from "../../../tests/helpers/anthropicDialect";
import { claudeSeatBox, seatBoxesFlushed } from "../../../tests/helpers/claudeSeatHarness";
import {
  finishSeatTurn,
  PERMISSION_ERROR,
  quietBridge,
  seatTurn,
  vaultOver,
} from "../../../tests/helpers/refusalSeat";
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
    const refused = await seatTurn(wired, id, vault, "hello");
    await refused.prompted;
    await finishSeatTurn(refused.session);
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
    await vault.signIn(id, quietBridge());
    expect(vault.servesSync(id)).toBe(true);
    expect(vault.availableModels()).toEqual(claudeAvailableModels());

    // Requests flow again: the provider answers, the turn ends clean, and
    // the vault hears the account was served.
    api.answer((request, res) => answerText(request, res, "Aye."));
    const before = api.requests.length;
    const clean = await seatTurn(wired, id, vault, "hello again");
    await clean.prompted;
    await finishSeatTurn(clean.session);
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
    const inFlight = await seatTurn(wired, id, vault, "start the work");
    await arrived;
    // The client's launch and the sign-in cannot share a millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await vault.signIn(id, quietBridge());
    refuse?.();
    await inFlight.prompted;
    await finishSeatTurn(inFlight.session);

    const failure = inFlight.events.find((event) => event.type === "turn_failed");
    expect(failure).toMatchObject({ cutOff: { class: "refused" } });
    // The refusal was about the login the captain just replaced: it is not held.
    expect(vault.servesSync(id)).toBe(true);
    expect(vault.availableModels()).toEqual(claudeAvailableModels());
    expect((await vault.views())[0]?.cutOff).toBeUndefined();

    // A request that begins after the sign-in and is refused is held.
    api.answer((_request, res) => writeAnthropicError(res, 403, PERMISSION_ERROR));
    const later = await seatTurn(wired, id, vault, "try again");
    await later.prompted;
    await finishSeatTurn(later.session);
    expect(vault.servesSync(id)).toBe(false);
    expect(wiredServed).toEqual([]);
  });
});
