import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startAppImageAfterExit } from "./appImageRestart";

// #697: the replaced file starts only after the installing process has ended,
// so it does not hand itself to the copy that is closing. Two states of the
// waited process cover that: already gone, and still running when the waiter
// starts. A wider order model is not what fails here.

describe("the replaced file starts only after the installing process has ended", () => {
  it("starts at once when the waited process is already gone", async () => {
    const dir = scratchDir("inf-appimage-restart-");
    const marker = join(dir, "started");
    const sleeper = spawn("/bin/sleep", ["30"]);
    const pid = requirePid(sleeper);
    sleeper.kill();
    await new Promise((resolve) => sleeper.once("exit", resolve));
    startAppImageAfterExit({
      target: "/bin/sh",
      args: ["-c", `kill -0 ${pid} 2>/dev/null && echo alive || echo dead > ${marker}`],
      env: { APPDIR: "/tmp/.mount_old", PATH: "/usr/bin:/bin" },
      pid,
    });
    await waitFor(marker);
    expect(readFileSync(marker, "utf8")).toBe("dead\n");
  });

  it("does not start while the waited process is still running", async () => {
    const dir = scratchDir("inf-appimage-restart-");
    const marker = join(dir, "started");
    const sleeper = spawn("/bin/sleep", ["30"]);
    const pid = requirePid(sleeper);
    startAppImageAfterExit({
      target: "/bin/sh",
      args: ["-c", `echo started > ${marker}`],
      env: { PATH: "/usr/bin:/bin" },
      pid,
    });
    await delay(200);
    expect(existsSync(marker)).toBe(false);
    sleeper.kill();
    await new Promise((resolve) => sleeper.once("exit", resolve));
    await waitFor(marker);
    expect(readFileSync(marker, "utf8")).toBe("started\n");
  });
});

function requirePid(child: ChildProcess): number {
  if (child.pid === undefined) throw new Error("the sleeper did not start");
  return child.pid;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(path: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await delay(20);
  }
}
