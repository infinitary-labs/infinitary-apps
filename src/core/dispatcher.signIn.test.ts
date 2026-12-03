import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

// INA-3 / issue 371: Turn on Jev closed without saving its key while an account
// sign-in waited on a person, because both ran one after the other.
it("saves a Decisions key while an account sign-in still waits on its person", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("dispatcher-sign-in-");
  const core = await startCore(fakeHost(userData).host);
  let endSignIn: () => void = () => undefined;
  try {
    vi.spyOn(core.services.vault, "add").mockImplementation(
      () => new Promise((_, reject) => (endSignIn = () => reject(new Error("ended")))),
    );
    const signIn = core.dispatch("inf:accounts:add", ["openai-codex", "oauth"]);
    void signIn.catch(() => undefined);
    const saved = await Promise.race([
      core.dispatch("inf:decisions:key:set", ["jev", "ts-stand-in-0000000000"]),
      new Promise((resolve) => setTimeout(() => resolve("still waiting"), 3000)),
    ]);
    expect(saved).not.toBe("still waiting");
    endSignIn();
    await expect(signIn).rejects.toThrow("ended");
  } finally {
    endSignIn();
    await core.dispose();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
