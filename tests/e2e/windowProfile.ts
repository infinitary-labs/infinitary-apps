import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Chromium's per-origin storage inside userData: the window's own memory. */
export const WINDOW_PROFILE_DIRS = [
  "Local Storage",
  "Session Storage",
  "IndexedDB",
  "databases",
  "WebStorage",
];

/** Deletes the window's own memory between two launches and keeps the app's data; answers what was there. */
export function wipeWindowProfile(userDataDir: string): string[] {
  const removed: string[] = [];
  for (const name of WINDOW_PROFILE_DIRS) {
    const dir = join(userDataDir, name);
    if (!existsSync(dir)) continue;
    // e2e-fixture: mutation -- Prove app settings survive removal of the window storage caches.
    rmSync(dir, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}
