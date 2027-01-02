import { keepTerminals, terminalsKept } from "@core/terminals/leaving";
import { afterEach, expect, it, vi } from "vitest";
import { terminalsThroughUpdate } from "./terminalHolder";
import type { WorkContext } from "./workContext";

vi.mock("electron", () => ({ app: { isPackaged: false, getVersion: () => "1.0.0" } }));
vi.mock("./workContext", () => ({ workContext: vi.fn() }));

afterEach(() => keepTerminals(false));

/** The app's ends for an update, its quit answering as told and noting what it does to the terminals. */
function throughUpdate(quit: () => Promise<boolean>) {
  const asItQuit: boolean[] = [];
  const updateNotReplaced = vi.fn(async () => {});
  const { updateRestart } = terminalsThroughUpdate(
    () => ({
      quitForUpdate: () => {
        asItQuit.push(terminalsKept());
        return quit();
      },
      updateNotReplaced,
    }),
    "/data",
    { place: { flavor: "release" }, personLauncher: {} } as unknown as WorkContext,
  );
  return { updateRestart, asItQuit, updateNotReplaced };
}

it("leaves the terminals running as an update's restart quits the app", async () => {
  const { updateRestart, asItQuit } = throughUpdate(async () => true);
  expect(await updateRestart.prepare(() => true)).toBe(true);
  expect(asItQuit).toEqual([true]);
  expect(terminalsKept()).toBe(true);
});

it("ends them at a later quit once the update was let go, failed or replaced nothing", async () => {
  const letGo = throughUpdate(async () => false);
  expect(await letGo.updateRestart.prepare(() => true)).toBe(false);
  expect(terminalsKept()).toBe(false);

  const failed = throughUpdate(() => Promise.reject(new Error("no")));
  await expect(failed.updateRestart.prepare(() => true)).rejects.toThrow("no");
  expect(terminalsKept()).toBe(false);

  const same = throughUpdate(async () => true);
  await same.updateRestart.prepare(() => true);
  await same.updateRestart.notReplaced();
  expect(terminalsKept()).toBe(false);
  expect(same.updateNotReplaced).toHaveBeenCalledOnce();
});
