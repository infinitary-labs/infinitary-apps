import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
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
  return { core, userData, ended, release: () => release(), finish };
}

// The captain's Turn on Jev closed without saving its key while a Codex
// sign-in was unfinished, because both ran one after the other.
it("stores a Decisions key and turns Jev on while an account sign-in still waits on its person", async () => {
  const { core, userData, ended, release, finish } = await coreWithSignInWaiting();
  try {
    const saved = await core.dispatch("inf:decisions:key:set", ["jev", "ts-stand-in-0000000000"]);
    expect(saved.natives.find((native) => native.id === "jev")?.keyStored).toBe(true);
    expect(readFileSync(join(userData, "decisions", "jev", "key"), "utf8")).toBe(
      "ts-stand-in-0000000000",
    );
    // The dialog's second step, the pick, does not wait either.
    const picked = await core.dispatch("inf:settings:decisions:set", [
      { ...saved.settings, answerer: { kind: "native", id: "jev" } },
    ]);
    expect(picked.settings.answerer).toEqual({ kind: "native", id: "jev" });
    // The sign-in is still waiting while the key is already stored.
    expect(await Promise.race([ended, Promise.resolve("still waiting")])).toBe("still waiting");
    release();
    expect(await ended).toBe("sign-in ended");
  } finally {
    await finish();
  }
}, 10_000);

// Credential operations keep their arrival order, as on the default branch: a
// removal waits for the sign-in before it, and only Jev's own writes do not.
it("keeps an account removal behind the sign-in before it, and not a Decisions key", async () => {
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
}, 10_000);
