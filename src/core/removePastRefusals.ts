import { join } from "node:path";
import { lstat, readdir, rm } from "./plainFs";

/**
 * Deletes a folder or file past whatever in it refuses removal; the answer
 * is the refusals. Node's recursive `rm` answers at the first refusal with
 * its other deletes still running, which would take what is written there
 * next.
 */
export async function removePastRefusals(path: string): Promise<unknown[]> {
  const stat = await lstat(path).catch(() => undefined);
  const refusals: unknown[] = [];
  if (stat?.isDirectory())
    for (const name of await readdir(path).catch(() => [] as string[]))
      refusals.push(...(await removePastRefusals(join(path, name))));
  // A folder that still holds something would add only that it is not empty.
  if (refusals.length > 0) return refusals;
  return rm(path, { recursive: true, force: true }).then(
    () => [],
    (refused: unknown) => [refused],
  );
}
