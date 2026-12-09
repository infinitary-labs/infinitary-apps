import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The reference the isolated launcher (`launchApp` in `tests/e2e/launch.ts`,
 * with `storeReference`) leaves in the data folder it runs the app on, for a
 * check outside Playwright that may run only on such a store: the Cursor
 * backend's live check (`tests/helpers/cursorAgentLiveCheck.ts`). It names
 * the store's own place, so a folder that only looks like one, or a copy of
 * the store, does not pass for it, while the store reached by another name
 * still does.
 */
export const STORE_REFERENCE_FILE = "isolated-launch.json";

export type StoreReference = { store: string };

/** Leaves the reference in a store the launcher is about to run the app on. */
export function issueStoreReference(userDataDir: string): void {
  const reference: StoreReference = { store: realpathSync(userDataDir) };
  writeFileSync(join(reference.store, STORE_REFERENCE_FILE), `${JSON.stringify(reference)}\n`, {
    mode: 0o600,
  });
}
