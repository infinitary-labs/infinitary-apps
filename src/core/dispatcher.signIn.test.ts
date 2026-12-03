import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

/** A started core whose account sign-in stays at an explicit barrier until `release` is called. */
async function coreWithSignInWaiting() {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("dispatcher-sign-in-");
  const core = await startCore(fakeHost(userData).host);
  let release: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const reachedSignIn = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.spyOn(core.services.vault, "add").mockImplementation(
    () =>
      new Promise((_, reject) => {
        release = () => reject(new Error("sign-in ended"));
        entered();
      }),
  );
  const signIn = core.dispatch("inf:accounts:add", ["openai-codex", "oauth"]);
  const ended = signIn.then(
    () => "signed in",
    (error: Error) => error.message,
  );
  await reachedSignIn;
  const finish = async () => {
    release();
    await ended;
    await core.dispose();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  };
  return { core, ended, release: () => release(), finish };
}

// The captain's Turn on Jev closed without saving its key while a Codex
// sign-in was unfinished, because both ran one after the other.
it("stores a Decisions key and turns Jev on while an account sign-in still waits on its person", async () => {
  const { core, ended, release, finish } = await coreWithSignInWaiting();
  try {
    const saved = await core.dispatch("inf:decisions:key:set", ["jev", "ts-stand-in-0000000000"]);
    expect(saved.settings.egress.jev?.enabled).toBe(true);
    // The sign-in is still waiting while the key is already stored.
    expect(await Promise.race([ended, Promise.resolve("still waiting")])).toBe("still waiting");
    release();
    expect(await ended).toBe("sign-in ended");
  } finally {
    await finish();
  }
});

// Removing an account must not be overtaken by a sign-in still writing its
// credential: it waits for the sign-in as on one queue, yet Jev does not.
it("holds an account removal behind the sign-in before it and not a Decisions key", async () => {
  const { core, ended, release, finish } = await coreWithSignInWaiting();
  const remove = vi.spyOn(core.services.vault, "remove").mockResolvedValue(undefined);
  try {
    const removal = core.dispatch("inf:accounts:remove", ["account-1"]).catch(() => undefined);
    await core.dispatch("inf:decisions:key:set", ["jev", "ts-stand-in-0000000000"]);
    expect(remove).not.toHaveBeenCalled();
    release();
    await ended;
    await removal;
    expect(remove).toHaveBeenCalledWith("account-1");
  } finally {
    await finish();
  }
});
