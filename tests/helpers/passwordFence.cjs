"use strict";

/**
 * The password fence of a test run: a system program that asks the person for
 * their password is refused before it starts. A Linux desktop with the app
 * installed has the app's polkit policy, so a test that reaches the real
 * `pkcheck` puts a dialog on that person's screen and leaves `pkcheck`
 * waiting for it, while a CI runner, which has no policy, says no in silence.
 * A test's own stand-in of the same name, in its own folder, still runs.
 *
 * It holds a program that `spawn` or `execFile` starts itself, not one a shell
 * starts (`exec`, `shell: true`, a script) or a synchronous call.
 * networkFence.cjs loads it, so it reaches every process that fence does.
 */

const { accessSync, constants } = require("node:fs");
const { ChildProcess } = require("node:child_process");
const path = require("node:path");

const INSTALLED = Symbol.for("infinitary.passwordFence");

/** Where a Linux system keeps its programs, and a test never writes. */
const SYSTEM = [
  "/usr/",
  "/bin/",
  "/sbin/",
  "/run/wrappers/",
  "/run/current-system/",
  "/nix/store/",
];

/** Which arguments make each program ask: pkexec always does, pkcheck only when allowed to. */
const ASKS = {
  pkexec: () => true,
  pkcheck: (args) => args.some((arg) => arg === "--allow-user-interaction" || arg === "-u"),
};

/** The file a spawn would start: a path as given, a bare name found on the child's search path. */
function programPath(file, envPairs, cwd) {
  if (file.includes("/")) return path.resolve(cwd || process.cwd(), file);
  const search = envPairs?.find((pair) => pair.startsWith("PATH="))?.slice("PATH=".length);
  for (const folder of (search ?? "/usr/bin:/bin").split(path.delimiter)) {
    const found = path.resolve(cwd || process.cwd(), folder, file);
    try {
      accessSync(found, constants.X_OK);
      return found;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

function install() {
  const spawn = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function fencedSpawn(options) {
    const asks = ASKS[path.basename(String(options.file))];
    if (asks?.(options.args ?? [])) {
      const program = programPath(String(options.file), options.envPairs, options.cwd);
      if (program && SYSTEM.some((folder) => program.startsWith(folder))) {
        throw new Error(
          `${program} asks this computer's person for their password, so the test run's password fence refuses to start it (tests/helpers/passwordFence.cjs). Stand in for the program, or for the call that starts it.`,
        );
      }
    }
    return spawn.call(this, options);
  };
}

if (!globalThis[INSTALLED]) {
  globalThis[INSTALLED] = true;
  install();
}
