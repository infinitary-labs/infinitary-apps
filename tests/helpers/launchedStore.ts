import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The reference the isolated launcher (`launchApp` in `tests/e2e/launch.ts`,
 * with `storeReference`) leaves in a data folder it made for a launch, for
 * a check outside Playwright that may run only on such a store: the Cursor
 * backend's live check (`tests/helpers/cursorAgentLiveCheck.ts`). It names
 * the store's own place, so a folder that only looks like one, or a copy of
 * the store, does not pass for it, while the store reached by another name
 * still does.
 */
export const STORE_REFERENCE_FILE = "isolated-launch.json";

export type StoreReference = { store: string };

/**
 * Leaves the reference in `store` once the running app says it opened that
 * folder (`opened`): a launch that failed before, or an app that opened
 * another folder, leaves none, and a store that holds one already is
 * refused rather than written over.
 */
export async function issueStoreReference(
  store: string,
  opened: () => Promise<string>,
): Promise<void> {
  const own = realpathSync(store);
  const where = await opened();
  if (realpathSync(where) !== own) {
    throw new Error(`the app opened ${where}, not the store ${store}`);
  }
  const reference: StoreReference = { store: own };
  writeFileSync(join(own, STORE_REFERENCE_FILE), `${JSON.stringify(reference)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
}
