import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { relaunchApp } from "./relaunch";

// Intent: the Linux in-app update said "This computer could not ask for your
// password" after any restart the app made itself. Electron's `app.relaunch`
// starts the new copy with no-new-privileges set, so pkexec exits 127; on Linux
// the app starts its new copy from a shell Node starts, once this program ends.

vi.setConfig({ testTimeout: 5_000 });

/** A stand-in for the app's program: it writes the words it was started with, one per line. */
function stubProgram(root: string): { program: string; said: string } {
  const program = join(root, "infinitary");
  const said = join(root, "said");
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > '${said}'\n`);
  chmodSync(program, 0o755);
  return { program, said };
}

function linuxHost(execPath: string, argv: string[]) {
  const started: ChildProcess[] = [];
  const spawnImpl = ((...args: Parameters<typeof spawn>) => {
    const child = spawn(...args);
    started.push(child);
    return child;
  }) as typeof spawn;
  return { host: { platform: "linux" as const, execPath, argv, spawnImpl }, started };
}

const ended = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));

describe("restarting the app on Linux", () => {
  it("starts the new copy with this one's command line only once this program has ended", async () => {
    const root = scratchDir("inf-relaunch-");
    const { program, said } = stubProgram(root);
    const app = { relaunch: vi.fn() };
    const { host, started } = linuxHost(program, [
      program,
      "--user-data-dir=/data/a folder",
      "--start-here",
    ]);

    relaunchApp(app, undefined, host);

    expect(app.relaunch).not.toHaveBeenCalled();
    const [waiter] = started;
    if (!waiter?.stdin) throw new Error("no restart was started");
    const exit = ended(waiter);
    // This program still runs: its end of the pipe is open, so nothing has started yet.
    // A shell that did not wait would have started the stand-in within a few
    // milliseconds; the window only gives it that chance, and a shell that waits
    // passes however long it is.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(waiter.exitCode).toBeNull();
    expect(existsSync(said)).toBe(false);
    // This program ends: its end of the pipe closes.
    waiter.stdin.end();
    expect(await exit).toBe(0);
    expect(readFileSync(said, "utf8")).toBe("--user-data-dir=/data/a folder\n--start-here\n");
  });

  it("starts a program the update moved, with no words, as app.relaunch does for execPath alone", async () => {
    const root = scratchDir("inf-relaunch-");
    const { program, said } = stubProgram(root);
    const app = { relaunch: vi.fn() };
    const { host, started } = linuxHost("/opt/Infinitary/infinitary", [
      "/opt/Infinitary/infinitary",
      "--old",
    ]);

    relaunchApp(app, { execPath: program, args: [] }, host);

    const [waiter] = started;
    if (!waiter?.stdin) throw new Error("no restart was started");
    const exit = ended(waiter);
    waiter.stdin.end();
    expect(await exit).toBe(0);
    expect(readFileSync(said, "utf8")).toBe("\n");
  });

  it("leaves a Mac or Windows restart to Electron", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const app = { relaunch: vi.fn() };
      const spawnImpl = vi.fn();
      relaunchApp(
        app,
        { args: ["--start-here"] },
        {
          platform,
          execPath: "/Applications/Infinitary.app/Contents/MacOS/Infinitary",
          argv: [],
          spawnImpl: spawnImpl as never,
        },
      );
      expect(app.relaunch).toHaveBeenCalledWith({ args: ["--start-here"] });
      expect(spawnImpl).not.toHaveBeenCalled();
    }
  });
});
