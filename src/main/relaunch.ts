import { type ChildProcess, spawn } from "node:child_process";
import type { Socket } from "node:net";
import type { App, RelaunchOptions } from "electron";
import { hostPlatform } from "../core/platform";

/**
 * The shell a Linux restart starts. Its standard input is a pipe only this
 * program holds, so reading it ends once this program has ended and the new
 * copy finds the data folder free, as Electron's relauncher waits; it then
 * becomes the new copy.
 */
export const LINUX_RELAUNCH_SCRIPT = 'while read -r _; do :; done; exec "$@" </dev/null';

/**
 * Starts the app again once this program ends, as Electron's `app.relaunch`
 * does, with its program and arguments (docs/alpha.md, "Updates on Linux").
 *
 * On Linux Electron's relauncher starts the new copy with no-new-privileges
 * set, which the copy keeps for its whole life: `pkexec` then exits 127
 * without asking for the password, so a deb or rpm update cannot install
 * after any restart the app made itself. A child Node starts carries no such
 * flag, so on Linux the new copy is started from one.
 */
export function relaunchApp(
  app: Pick<App, "relaunch">,
  options: RelaunchOptions = {},
  host: {
    platform: NodeJS.Platform;
    execPath: string;
    argv: readonly string[];
    spawnImpl: typeof spawn;
  } = {
    platform: hostPlatform(),
    execPath: process.execPath,
    argv: process.argv,
    spawnImpl: spawn,
  },
): void {
  if (host.platform !== "linux") {
    app.relaunch(options);
    return;
  }
  // Electron's own reading: either option replaces the whole command line,
  // and with neither the new copy gets this one's.
  const overridden = options.execPath !== undefined || options.args !== undefined;
  const program = options.execPath ?? host.execPath;
  const args = overridden ? (options.args ?? []) : host.argv.slice(1);
  let child: ChildProcess;
  try {
    child = host.spawnImpl(
      "/bin/sh",
      ["-c", LINUX_RELAUNCH_SCRIPT, "infinitary-relaunch", program, ...args],
      {
        detached: true,
        stdio: ["pipe", "inherit", "inherit"],
        // The new copy is this program again, so it gets this program's own
        // environment, as `app.relaunch` gives it, not a child's (`hostEnv`),
        // which drops settings the app reads about itself.
        env: process.env,
      },
    );
  } catch (caught) {
    console.warn(`[relaunch] could not start the new copy: ${(caught as Error).message}`);
    app.relaunch(options);
    return;
  }
  child.once("error", (caught) => {
    console.warn(`[relaunch] could not start the new copy: ${caught.message}`);
  });
  // Nothing here waits on the shell: it outlives this program on its own.
  child.unref();
  (child.stdin as Socket | null)?.unref();
}
