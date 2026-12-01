import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountDir,
  accountRef,
  fakeClient,
  fakeStore,
} from "../../../tests/helpers/claudeAuthDoubles";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readClaudeAccess } from "./claudeAccess";
import { ClaudeAuthBackend } from "./claudeAuth";
import { registerAppSetupTokens } from "./claudeSetupToken";

/**
 * A chosen Claude account is the only one used (docs/claude-accounts.md,
 * "Choosing: pinned is the default"): when its token cannot be read the
 * account reads as signed out, never as the sign-in another login holds.
 */
describe("a pinned setup token that cannot be read", () => {
  afterEach(() => {
    registerAppSetupTokens(undefined);
    vi.unstubAllEnvs();
  });

  function backend(store: string, client: ReturnType<typeof fakeClient>) {
    return new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => store,
      access: () => readClaudeAccess(),
      setupToken: async () => undefined,
    });
  }

  it("reads no account, never the sign-in", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-pinned-"));
    const client = fakeClient({ identity: { email: "kun@example.com", plan: "max" } });
    const store = accountDir("access-setup-token-pinned");
    writeFileSync(join(store, "credential"), "a-subscription-login");
    registerAppSetupTokens({ read: async () => undefined, pinned: true });

    const health = await backend(store, client).health(accountRef(store));

    expect(health.state).toBe("unsigned");
    expect(health.access).toBeUndefined();
  });

  it("keeps the sign-in when the person did not pin a token", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-pinned-"));
    const client = fakeClient({ identity: { email: "kun@example.com", plan: "max" } });
    const store = accountDir("access-setup-token-free");
    writeFileSync(join(store, "credential"), "a-subscription-login");
    registerAppSetupTokens({ read: async () => undefined, pinned: false });

    const health = await backend(store, client).health(accountRef(store));

    expect(health).toMatchObject({ state: "healthy", authType: "oauth" });
  });
});
