import type { OwnEarlierAt } from "@shared/workCopies";
import { ownWorkAt } from "../batches/ownEarlier";
import { changedFiles } from "./changedFiles";
import { commitOf } from "./stackedBase";

/** Text lines a diff adds and deletes. */
export type LineTotals = { added: number; deleted: number };

/**
 * The text lines between two commits, the files the project marks generated
 * counted apart (`generated`, absent when they changed no line), so a
 * regenerated table never reads as written work and is still named.
 */
export async function countChangeLines(
  repoDir: string,
  base: string,
  head: string,
): Promise<LineTotals & { generated?: LineTotals }> {
  const written: LineTotals = { added: 0, deleted: 0 };
  const made: LineTotals = { added: 0, deleted: 0 };
  // The list a reader opens from the count is this same reading, so its files add up to it.
  for (const { lines, generated } of await changedFiles(repoDir, base, head)) {
    const into = generated ? made : written;
    into.added += lines?.added ?? 0;
    into.deleted += lines?.deleted ?? 0;
  }
  return made.added || made.deleted ? { ...written, generated: made } : written;
}

/**
 * The batch version a change's lines are counted from, with the change's own
 * earlier versions it carried (`ownEarlier`) taken out first, as the combine
 * does (`ownWork`, `../batches/ownEarlier`), so their files count as the
 * change's own (docs/forge.md, "Line counts on merge cards"). The version
 * itself where it carried none, or, as `ownLeftIn`, where that work cannot be
 * told or taken out, since the combine then leaves the change out. A review's
 * brief names this commit, and a brief that changed is served again, so
 * reading the same version twice answers the same id.
 */
export async function batchCountBase(
  repoDir: string,
  read: { batch: string; head: string; main: string; ownEarlier: readonly OwnEarlierAt[] },
): Promise<{ base: string; ownLeftIn?: true }> {
  const { batch } = read;
  const own = read.ownEarlier.find((entry) => entry.version === batch);
  if (!own) return { base: batch };
  const work = await ownWorkAt({
    repoDir,
    version: batch,
    changes: own.changes,
    places: own.places,
    from: batch,
    theirs: read.head,
    tip: read.main,
  });
  if (!work) return { base: batch, ownLeftIn: true };
  if (work.from === batch) return { base: batch };
  return { base: await commitOf(repoDir, `${work.from}^{tree}`, [batch]) };
}
