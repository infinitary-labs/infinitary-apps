import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * WSLg mounts its system distribution here, with the versions file that
 * identifies it (`docs/architecture.md`, "Desktop platform facts").
 */
export const WSLG_VERSIONS_FILE = "/mnt/wslg/versions.txt";

/** Chromium's switch for the display system whose WSLg window shows the mouse cursor. */
export const WAYLAND_WINDOW_SWITCH = "--ozone-platform=wayland";

export type WindowWayland = {
  platform: NodeJS.Platform;
  /** Chromium's display system, `app.commandLine.getSwitchValue("ozone-platform")`. */
  chromiumPlatform: string;
  /** This process's arguments, whose platform switches the person chose win. */
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  /** A window launch that stays hidden shows no cursor and keeps its display system. */
  hidden: boolean;
  /** Tests pass WSLg's mount and socket answers; by default both are read from the system. */
  wslg?: boolean;
  waylandSocket?: boolean;
  /** The program this process runs, defaulting to `process.execPath`. */
  execPath?: string;
  /** Replaces this process; tests stand in for `process.execve`. */
  execve?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => never;
};

/**
 * Whether a visible window must start again on Chromium's Wayland platform.
 *
 * WSLg runs a Wayland compositor without naming a Wayland session, so
 * Chromium chooses X11. Its X11 windows under WSLg show no mouse cursor,
 * though hover highlights follow it (microsoft/wslg#1460); a window on
 * WSLg's Wayland shows the cursor. Chromium chooses its platform once,
 * before the app's code runs, so the same process starts again with the
 * switch (see `relaunchWindowOnWayland`).
 */
export function startsWindowOnWayland(input: WindowWayland): boolean {
  if (input.platform !== "linux" || input.hidden || input.chromiumPlatform !== "x11") return false;
  const wslg = input.wslg ?? existsSync(WSLG_VERSIONS_FILE);
  const waylandSocket = input.waylandSocket ?? hasWaylandSocket(input.env);
  if (!wslg || !waylandSocket) return false;
  // A platform the person named in Electron's hint or on the command line is kept.
  if (input.env.ELECTRON_OZONE_PLATFORM_HINT?.trim().toLowerCase() === "x11") return false;
  return !input.argv.some(isPlatformSwitch);
}

/**
 * This process's arguments as `process.execve` takes them, the Wayland switch
 * last (Electron reads switches after the app path).
 */
export function waylandWindowArgs(argv: readonly string[]): string[] {
  return [...argv, WAYLAND_WINDOW_SWITCH];
}

/**
 * Replaces this process with the same start on Wayland where the window needs
 * it, before the app takes a lock or opens anything. `process.execve` keeps
 * the process number, its terminal and its group, so the person's start
 * stays the same process and nothing starts it again.
 */
export function relaunchWindowOnWayland(input: WindowWayland): void {
  if (!startsWindowOnWayland(input)) return;
  const execve = input.execve ?? process.execve;
  if (!execve) return;
  try {
    execve(input.execPath ?? process.execPath, waylandWindowArgs(input.argv), input.env);
  } catch (error) {
    // Without the restart the window still opens on X11; only the cursor stays hidden.
    console.warn(`[wslg] the window kept X11: ${(error as Error).message}`);
  }
}

/**
 * WSLg's mount can be there while its compositor is not: its socket tells the
 * Wayland start will connect.
 */
export function hasWaylandSocket(env: NodeJS.ProcessEnv): boolean {
  const display = env.WAYLAND_DISPLAY;
  if (!display) return false;
  const path = display.startsWith("/")
    ? display
    : env.XDG_RUNTIME_DIR
      ? join(env.XDG_RUNTIME_DIR, display)
      : undefined;
  if (!path) return false;
  try {
    return statSync(path).isSocket();
  } catch {
    return false;
  }
}

function isPlatformSwitch(arg: string): boolean {
  return (
    arg === "--ozone-platform" ||
    arg.startsWith("--ozone-platform=") ||
    arg === "--ozone-platform-hint" ||
    arg.startsWith("--ozone-platform-hint=")
  );
}
