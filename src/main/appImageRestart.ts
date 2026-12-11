import { type SpawnOptions, spawn } from "node:child_process";
import { dirname } from "node:path";

/**
 * The AppImage runtime's own variables. The new file sets them again from
 * the file it mounts; keeping the old ones would point it at the mount this
 * process is about to tear down (#697).
 */
const RUNTIME_KEYS = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] as const;

/**
 * What a Linux program searches when the old mount was the whole path.
 * fusermount lives on this path, and the new file cannot mount without it.
 */
const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * A search-path entry that belongs to the old mount: the mount itself, or a
 * path under it. A sibling whose name only starts with the mount's name is
 * not under it.
 */
function underMount(entry: string, mount: string): boolean {
  const root = mount.replace(/\/+$/, "");
  if (root === "") return false;
  return entry === root || entry.startsWith(`${root}/`);
}

/**
 * `value` with the old mount's entries taken out. An empty component would
 * search the waiter's working directory, which is not a path the person set,
 * so it goes too. Nothing left means the caller should not pass the variable.
 */
export function withoutMount(
  value: string | undefined,
  mount: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const kept = value.split(":").filter((entry) => {
    if (entry === "") return false;
    return mount === undefined || !underMount(entry, mount);
  });
  return kept.length > 0 ? kept.join(":") : undefined;
}

/** The environment the replaced file starts with: no old mount, no old runtime names. */
export function envForReplacedAppImage(
  env: NodeJS.ProcessEnv,
  mount: string | undefined,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  for (const key of RUNTIME_KEYS) delete next[key];
  const path = withoutMount(env.PATH, mount);
  const libs = withoutMount(env.LD_LIBRARY_PATH, mount);
  next.PATH = path ?? SYSTEM_PATH;
  if (libs === undefined) delete next.LD_LIBRARY_PATH;
  else next.LD_LIBRARY_PATH = libs;
  return next;
}

/**
 * Waits until process `$1` is gone, then replaces itself with `$2` and the
 * remaining arguments. The wait is what keeps the new copy from handing
 * itself to the one that is closing: that copy still holds the
 * single-instance lock and the data-folder lock until it has exited.
 */
const WAIT_THEN_EXEC = [
  // i18n-exempt: a shell script /bin/sh runs, read by no person
  'while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.05; done',
  "target=$2",
  "shift 2",
  // i18n-exempt: a shell script /bin/sh runs, read by no person
  'exec "$target" "$@"',
].join("\n");

export type AppImageRestart = {
  target: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  /** The process the new file waits for. This process, when the app is restarting itself. */
  pid: number;
  spawnImpl?: typeof spawn;
};

/**
 * Starts `target` from this process, once `pid` has exited.
 *
 * Electron's relaunch helper is itself started with no_new_privs, which it
 * cannot clear, so a replaced AppImage's setuid fusermount cannot mount the
 * file and the file exits before any app code runs (#697). This process can
 * still start a program that gains those privileges. The child does not
 * inherit the old mount's library path: that mount is removed when `pid` ends.
 */
export function startAppImageAfterExit(options: AppImageRestart): void {
  const mount = options.env.APPDIR;
  const env = envForReplacedAppImage(options.env, mount);
  const spawnImpl = options.spawnImpl ?? spawn;
  const child = spawnImpl(
    "/bin/sh",
    [
      "-c",
      WAIT_THEN_EXEC,
      "infinitary-appimage-restart",
      String(options.pid),
      options.target,
      ...options.args,
    ],
    {
      detached: true,
      stdio: "ignore",
      env,
      cwd: dirname(options.target),
    } satisfies SpawnOptions,
  );
  // A start that fails after this returns would otherwise be an unhandled
  // error on a process that is about to quit, with nobody left to read it.
  child.on("error", (error) => {
    console.warn(`[update] the replaced AppImage did not start: ${error.message}`);
  });
  child.unref();
}

export type RelaunchChoice = "appimage" | "electron" | "held";

/**
 * Starts this copy again. On Linux an AppImage path is started from this
 * process once this process has ended. Any other path uses Electron's
 * relaunch. An isolated run starts nothing: its starter starts it again.
 */
export function relaunchInstalledCopy(options: {
  platform: NodeJS.Platform;
  isolated: boolean;
  execPath?: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  pid: number;
  electronRelaunch: (execPath: string | undefined, args: readonly string[]) => void;
  spawnImpl?: typeof spawn;
}): RelaunchChoice {
  if (options.isolated) return "held";
  if (options.platform === "linux" && options.execPath) {
    startAppImageAfterExit({
      target: options.execPath,
      args: options.args,
      env: options.env,
      pid: options.pid,
      spawnImpl: options.spawnImpl,
    });
    return "appimage";
  }
  options.electronRelaunch(options.execPath, options.args);
  return "electron";
}
