import type { ChangeHunk } from "@shared/changeLines";

/**
 * Where the pages of a file's lines meet (docs/card-authoring.md, "Reading a
 * change's lines"), for every view that joins them one after another.
 */

/** Where a hunk's lines end, in the file before the change and after it. */
function endOf(hunk: ChangeHunk): { before: number; after: number } {
  const count = (kind: "added" | "deleted") =>
    hunk.lines.filter((line) => line.kind !== kind).length;
  return { before: hunk.before + count("added"), after: hunk.after + count("deleted") };
}

/** Whether `page` starts at the very line after `last`, with none left out between. */
export function goesOn(last: ChangeHunk[] | undefined, page: ChangeHunk[]): boolean {
  const end = last?.at(-1);
  const start = page[0];
  if (!end || !start) return true;
  const { before, after } = endOf(end);
  return before === start.before && after === start.after;
}

/** The largest line number shown, so every page's numbers take one width. */
export function lastNumber(pages: readonly ChangeHunk[][]): number {
  const last = pages.at(-1)?.at(-1);
  if (!last) return 0;
  const { before, after } = endOf(last);
  return Math.max(before, after);
}
