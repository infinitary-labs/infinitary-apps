import { lstat } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";

type LocalPathSystem = {
  home: string;
  exists?: (path: string) => Promise<boolean>;
};

async function itemExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The path words name on this computer: `~/` is this account's home; anything not absolute names nothing. */
export function resolveLocalPath(written: string, home: string): string | null {
  const expanded =
    written === "~" ? home : written.startsWith("~/") ? join(home, written.slice(2)) : written;
  return isAbsolute(expanded) ? normalize(expanded) : null;
}

/** Which of the paths words write name an item on this computer, as written. */
export async function existingLocalPaths(
  written: readonly string[],
  system: LocalPathSystem,
): Promise<string[]> {
  const exists = system.exists ?? itemExists;
  const found = await Promise.all(
    written.map(async (each) => {
      const path = resolveLocalPath(each, system.home);
      return path !== null && (await exists(path)) ? each : null;
    }),
  );
  return found.filter((each): each is string => each !== null);
}

/**
 * Shows the item a path names in the system's file browser, selected in its
 * folder. It never opens or runs the item, so a path a card writes can do no
 * more than a person browsing to it would.
 */
export async function revealLocalPath(
  written: string,
  system: LocalPathSystem & { showItemInFolder: (path: string) => void },
): Promise<{ ok: true } | { ok: false; missing: true }> {
  const path = resolveLocalPath(written, system.home);
  if (path === null || !(await (system.exists ?? itemExists)(path)))
    return { ok: false, missing: true };
  system.showItemInFolder(path);
  return { ok: true };
}
