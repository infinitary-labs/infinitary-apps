import { join } from "node:path";
import type { AccountBackend } from "../../src/core/accounts/accountBackend";
import { statusFromHealth } from "../../src/core/accounts/accountBackend";
import type { CredentialHealth, CredentialStamp } from "../../src/core/accounts/credentialHealth";
import { claudeAvailableModels } from "../../src/core/claude/claudeModels";
import { AccountVault } from "../../src/core/pi/accountVault";
import type { AuthInteractionBridge } from "../../src/core/pi/piAuth";
import type { ModelSession, SessionEvent } from "../../src/core/session/session";
import { CLAUDE_PROVIDER_ID } from "../../src/shared/providers";
import type { ClaudeSeatBox } from "./claudeSeatHarness";
import { scratchDir } from "./scratchDirs";

/**
 * What a test of a refused Claude login shares (docs/quota.md, "A refusal and
 * the sign-in it was about"): the app's account vault over a Claude whose
 * login the test can read and rewrite, and a seat turn on the boxed client
 * whose failed turn goes to the vault the way the services send it. Used by
 * the integration test and by `scripts/refused-clears.ts`, so the command
 * proves the same flow the test does. No credential is read, no sign-in
 * starts, nothing is billed.
 */

export const REFUSAL_MODEL = "claude-opus-5-5";

/** The provider's words for a login its organisation does not allow: HTTP 403. */
export const PERMISSION_ERROR = {
  type: "permission_error",
  message: "OAuth authentication is currently not allowed for this organization.",
};

/** A sign-in that asks the person nothing: the backend is a stand-in. */
export function quietBridge(): AuthInteractionBridge {
  return {
    prompt: async () => "answer",
    notify: () => {},
    openExternal: async () => {},
  };
}

/** The app's vault over a Claude whose login the test can read and rewrite. */
export async function vaultOver() {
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
  const account = await vault.add(CLAUDE_PROVIDER_ID, "oauth", quietBridge());
  return { vault, id: account.id, facts };
}

/** A seat turn on the boxed client, its failed turn handed to the vault the way the services do. */
export async function seatTurn(
  box: ClaudeSeatBox,
  accountId: string,
  vault: AccountVault,
  text: string,
) {
  const session = await box.factory({
    cwd: box.cwd,
    sessionsDir: join(box.home, "firstmate", "sessions"),
    binding: { backend: "claude", accountId },
    model: { provider: "anthropic-claude", id: REFUSAL_MODEL },
    tools: [],
    instructions: { text: "Answer in one line.", sha: "sha-instructions" },
  });
  const events: SessionEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
    if (event.type === "turn_failed" && event.cutOff) vault.noteCutOff(accountId, event.cutOff);
  });
  const prompted = session.prompt(text);
  return { session, events, prompted };
}

export async function finishSeatTurn(session: ModelSession): Promise<void> {
  session.dispose();
  await session.closed();
}
