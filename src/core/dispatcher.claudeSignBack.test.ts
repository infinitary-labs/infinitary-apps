import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

// Claude's client stands in whole: the one person it signs in, and no real
// login, keychain or program behind it.
vi.mock("./claude/claudeAuth", async (importOriginal) => {
  const { statusFromHealth } = await import("./accounts/accountBackend");
  const health = {
    state: "healthy" as const,
    authType: "oauth" as const,
    identity: { label: "first@example.com", plan: "Max" },
    stamp: { login: "first-login" },
  };
  return {
    ...(await importOriginal<typeof import("./claude/claudeAuth")>()),
    ClaudeAuthBackend: class {
      readonly id = "claude";
      authTypes = () => ["oauth"];
      access = async () => undefined;
      login = async () => {};
      logout = async () => ({ login: "kept" });
      health = async () => health;
      renew = async () => ({ outcome: "unsupported" });
      status = async () => statusFromHealth(health);
      binding = () => ({ via: "default-login", configDir: process.env.HOME });
    },
  };
});

// The ask: signing a Claude account out and in again keeps what went by its id,
// the first mate's choice of account among it.
it("gives the first mate its Claude account back, unless it was moved since", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const home = scratchDir("claude-sign-back-home-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const userData = scratchDir("claude-sign-back-data-");
  const core = await startCore(fakeHost(userData).host);
  const { settings } = core.services;
  vi.spyOn(core.services.servedModels, "refresh").mockResolvedValue(undefined);
  vi.spyOn(core.services.firstmate, "applyAccountSetting").mockResolvedValue(undefined);
  // Local sign-ins resolve to the account; the dispatch type also covers device sign-ins.
  const signIn = async () =>
    (await core.dispatch("inf:accounts:add", [CLAUDE_PROVIDER_ID, "oauth", undefined])) as {
      id: string;
    };
  const signOut = (id: string) => core.dispatch("inf:accounts:remove", [id]);
  try {
    const { id } = await signIn();
    await core.dispatch("inf:settings:firstmate-account:set", [id]);

    await signOut(id);
    expect(settings.getFirstmateAccount()).toBeNull();
    expect((await signIn()).id).toBe(id);
    expect(settings.getFirstmateAccount()).toBe(id);

    // Choosing again while it is signed out ends the claim.
    await signOut(id);
    await core.dispatch("inf:settings:firstmate-account:set", [null]);
    await signIn();
    expect(settings.getFirstmateAccount()).toBeNull();

    // So does a first mate that has moved to another provider's model.
    await core.dispatch("inf:settings:firstmate-account:set", [id]);
    await signOut(id);
    settings.setFirstmateModel({ provider: "openai-codex", id: "gpt-5.5" });
    await signIn();
    expect(settings.getFirstmateAccount()).toBeNull();
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
  }
}, 60_000);
