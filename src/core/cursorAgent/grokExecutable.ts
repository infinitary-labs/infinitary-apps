import { accessSync, constants, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import type { AcpWords } from "../acp/acpConnection";
import { hostPlatform } from "../platform";

/**
 * Cursor's agent program the person installed, Grok Build (`grok`), found
 * the way the Antigravity program is found (`agyExecutable.ts`): the
 * folders its installers use, then the search path the host's environment
 * carries. The app ships and downloads none, and never runs a path inside
 * its own archive.
 *
 * Only `grok` is looked for. The installer also links `cursor-agent` and
 * `agent`, but only where nothing else holds the name, so either may still
 * be Cursor's older command-line program, which speaks no Agent Client
 * Protocol.
 */

export type GrokExecutableOptions = {
  readonly platform?: NodeJS.Platform;
  readonly isExecutable?: (path: string) => boolean;
};

/**
 * The folders an install puts `grok` in, before the search path is read:
 * on Windows, `install.ps1` puts `grok.exe` in `%GROK_HOME%\bin`, by default
 * `%USERPROFILE%\.grok\bin`; on macOS and Linux, `install.sh` puts `grok` in
 * `$GROK_HOME/bin`, by default `~/.grok/bin`, and links it from
 * `~/.local/bin`, beside Homebrew and `/usr/local/bin`. Under the Cursor
 * command-line program's switch the installer leaves `$GROK_HOME/bin/grok`
 * out, and `~/.local/bin/grok` is the one link.
 */
function knownHomes(env: NodeJS.ProcessEnv, isWindows: boolean): string[] {
  const grokHome = env.GROK_HOME?.trim();
  if (isWindows) {
    const profile = env.USERPROFILE?.trim();
    const home = grokHome || (profile ? win32.join(profile, ".grok") : undefined);
    return home ? [win32.join(home, "bin")] : [];
  }
  const home = env.HOME;
  const ownHome = grokHome || (home ? posix.join(home, ".grok") : undefined);
  return [
    ...(ownHome ? [posix.join(ownHome, "bin")] : []),
    ...(home ? [posix.join(home, ".local", "bin")] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

export function resolveGrokExecutable(
  env: NodeJS.ProcessEnv,
  options: GrokExecutableOptions = {},
): string | undefined {
  const isWindows = (options.platform ?? hostPlatform()) === "win32";
  const pathMod = isWindows ? win32 : posix;
  const program = isWindows ? "grok.exe" : "grok";
  const check = options.isExecutable ?? isExecutable;
  for (const dir of knownHomes(env, isWindows)) {
    const candidate = pathMod.join(dir, program);
    if (check(candidate) && !candidate.includes(".asar")) return candidate;
  }
  for (const dir of (env.PATH ?? "").split(pathMod.delimiter)) {
    if (!dir) continue;
    const candidate = pathMod.join(dir, program);
    if (check(candidate) && !candidate.includes(".asar")) return candidate;
  }
  return undefined;
}

/** Whether `path` is a file this user may run. */
export function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** What a connection to the program says when it stops or refuses (`AcpConnection`). */
export const GROK_ACP_WORDS: AcpWords = {
  stopped: () => m.accountsCursorAgentStopped(),
  stoppedSaying: (detail) => m.accountsCursorAgentStoppedSaying({ detail }),
  // i18n-exempt: an Error's raw text when the program sends no words of its own
  refused: () => "Grok Build refused the request.",
};
