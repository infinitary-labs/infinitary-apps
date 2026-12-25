import { execFile, execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { hostEnv } from "@core/hostEnv";
import {
  DIRECT_MAC_INSTALLATION,
  MAC_INSTALLATION_ATTRIBUTE,
  MAC_INSTALLATION_RESOURCE,
  type MacInstallation,
  parseMacInstallation,
} from "@core/update/macInstallation";
import { isNewerVersion } from "@shared/semver";

/**
 * Where a first mate arriving on a Mac runs from (docs/devices.md, "The
 * first mate's copy on a Mac"; #1605): never the copy the work keeps in its data folder's
 * `app/`, which macOS reads as outside Applications and which carries no
 * installation receipt, so it could never update itself. It runs from a copy
 * in that account's own `~/Applications`, as the welcome screen's Another
 * computer keeps one (`homeReceive`, src/core/devices/farHome.ts), which needs
 * no administrator and which Electron counts as Applications.
 */

/** What placing the copy asks of the Mac; a test stands each one in. */
export type HomeCopySystem = {
  /** Copies a bundle whole, its extended attributes included. */
  copy: (from: string, to: string) => Promise<void>;
  /** Writes a disk image's receipt on the bundle. */
  mark: (bundle: string) => Promise<void>;
  /** The bundle's own version; null when unread. */
  version: (bundle: string) => string | null;
  receipt: (bundle: string) => MacInstallation["kind"];
};

const run = promisify(execFile);

/** The Mac's own tools: `ditto` keeps extended attributes, which Node's copy drops. */
export const MAC_HOME_COPY_SYSTEM: HomeCopySystem = {
  copy: async (from, to) => {
    await run("/usr/bin/ditto", [from, to], { env: hostEnv() });
  },
  mark: async (bundle) => {
    await run(
      "/usr/bin/xattr",
      [
        "-w",
        MAC_INSTALLATION_ATTRIBUTE,
        DIRECT_MAC_INSTALLATION,
        join(bundle, MAC_INSTALLATION_RESOURCE),
      ],
      { env: hostEnv() },
    );
  },
  version: (bundle) => {
    try {
      const read = execFileSync(
        "/usr/bin/plutil",
        [
          "-extract",
          "CFBundleShortVersionString",
          "raw",
          "-o",
          "-",
          join(bundle, "Contents", "Info.plist"),
        ],
        { env: hostEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      return read || null;
    } catch {
      return null;
    }
  },
  receipt: (bundle) => {
    try {
      return parseMacInstallation(
        execFileSync(
          "/usr/bin/xattr",
          ["-p", MAC_INSTALLATION_ATTRIBUTE, join(bundle, MAC_INSTALLATION_RESOURCE)],
          { env: hostEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        ).trim(),
      ).kind;
    } catch {
      return "unknown";
    }
  },
};

/** The first mate's copy in `~/Applications` for a kept Mac bundle; null for any other kept copy. */
export function homeCopyOf(kept: string | null, homeDir: string): string | null {
  if (!kept?.endsWith(".app")) return null;
  return join(homeDir, "Applications", basename(kept));
}

/**
 * A copy already there that the first mate keeps: one newer than the kept
 * copy, which it updated itself, and one of the same version whose
 * installation is confirmed. Placing the kept copy over a newer one would take
 * the record back to a version older than it.
 */
function keeps(placed: string, kept: string, system: HomeCopySystem): boolean {
  if (!existsSync(placed)) return false;
  const there = system.version(placed);
  const ours = system.version(kept);
  if (!there || !ours) return false;
  if (isNewerVersion(there, ours)) return true;
  return there === ours && system.receipt(placed) !== "unknown";
}

/**
 * Places the kept copy in `~/Applications`, marked as a disk image's copy,
 * since Infinitary itself installs and updates it, and answers it; a copy the
 * first mate keeps there is answered as it is. The new copy is whole before
 * it replaces the one there. Null where the kept copy is no Mac bundle, or
 * where placing it failed, which `log` says; the first mate then starts from
 * the kept copy, as the Ready list said it would (`homeSelfUpdate`).
 */
export async function placeHomeCopy(options: {
  kept: string | null;
  homeDir: string;
  system?: HomeCopySystem;
  log: (line: string) => void;
}): Promise<string | null> {
  const { kept, homeDir, log } = options;
  const system = options.system ?? MAC_HOME_COPY_SYSTEM;
  const placed = homeCopyOf(kept, homeDir);
  if (!kept || !placed || !existsSync(kept)) return null;
  if (keeps(placed, kept, system)) return placed;
  const folder = dirname(placed);
  let staging: string | null = null;
  try {
    mkdirSync(folder, { recursive: true });
    staging = mkdtempSync(join(folder, ".infinitary-"));
    const next = join(staging, basename(placed));
    await system.copy(kept, next);
    await system.mark(next);
    if (existsSync(placed)) renameSync(placed, join(staging, "replaced.app"));
    renameSync(next, placed);
    return placed;
  } catch (caught) {
    // i18n-exempt: a line of the work log, never shown
    log(`could not place the first mate's copy in Applications: ${String(caught)}`);
    return null;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}

/** The copy a first mate started here runs from without placing one: one placed before, else the kept copy. */
export function homeCopyPlaced(kept: string | null, homeDir: string): string | null {
  const placed = homeCopyOf(kept, homeDir);
  return placed && existsSync(placed) ? placed : kept;
}

/**
 * Whether a first mate started here could update itself, for the Ready
 * list's facts: false where it would start from a kept Mac copy that cannot
 * be placed in `~/Applications`, since that folder cannot be written.
 * Undefined where nothing is kept, or the kept copy is no Mac bundle: the
 * first mate then runs from the copy the work runs from, as any window does.
 */
export function homeSelfUpdate(
  kept: string | null,
  homeDir: string,
  canWrite: (path: string) => boolean = writable,
): boolean | undefined {
  const placed = homeCopyOf(kept, homeDir);
  if (!placed) return undefined;
  if (existsSync(placed)) return canWrite(placed) && canWrite(dirname(placed));
  for (let at = dirname(placed); ; at = dirname(at)) {
    if (existsSync(at)) return canWrite(at);
    if (dirname(at) === at) return false;
  }
}

function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
