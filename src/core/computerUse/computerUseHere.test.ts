import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openAtTheHome, startComputerUse } from "./computerUseHere";
import { NOTHING_ALLOWED } from "./permission";

vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));
const processes = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...processes,
}));

it("gives no task the command while nothing is allowed, and makes no folder and no process", async () => {
  const dir = join(scratchDir("inf-computer-home-"), "computer-use");
  const started = startComputerUse({
    dir,
    permission: NOTHING_ALLOWED,
    policyOff: () => false,
    onPolicy: () => undefined,
    open: () => true,
    sandboxed: () => false,
    pictures: () => join(dir, "pictures"),
  });
  await started?.owner.tend();
  expect(started?.owner.forTask("a")).toBeUndefined();
  // A command that reached the owner some other way is refused there too.
  const asked = await started?.owner.run("a", "computer.open", { app: "Notes", reason: "a look" });
  expect(asked).toMatchObject({ refused: "refused", text: expect.stringContaining("not on") });
  await started?.close();
  expect(existsSync(dir)).toBe(false);
  expect(processes.spawn).not.toHaveBeenCalled();
  expect(processes.execFile).not.toHaveBeenCalled();
});

it("holds an app at the home only for an open task that runs there", () => {
  expect(openAtTheHome({ status: "active", deviceId: null })).toBe(true);
  expect(openAtTheHome({ status: "active", deviceId: "another-computer" })).toBe(false);
  expect(openAtTheHome({ status: "done", deviceId: null })).toBe(false);
  expect(openAtTheHome({ status: "dropped", deviceId: null })).toBe(false);
  expect(openAtTheHome(null)).toBe(false);
});
