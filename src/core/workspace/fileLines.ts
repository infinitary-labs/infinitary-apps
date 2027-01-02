import {
  CHANGE_LINE_LENGTH,
  CHANGE_LINES_PAGE,
  CHANGE_PAGE_CHARACTERS,
  type ChangeHunk,
  type ChangeLine,
} from "@shared/changeLines";
import { markHidden } from "@shared/hiddenCharacters";
import { CHANGE_DIFF, type FileChange } from "./changedFiles";
import { git } from "./git";

type RawLine = { kind: ChangeLine["kind"]; text: string; last?: true };
type RawHunk = { before: number; after: number; lines: RawLine[] };

const KINDS: Record<string, ChangeLine["kind"]> = { " ": "same", "+": "added", "-": "deleted" };

/** The hunks of git's patch of one file. A change of type is two patches, read as one. */
export function hunksOf(patch: string): RawHunk[] {
  const hunks: RawHunk[] = [];
  let left = { before: 0, after: 0 };
  let hunk: RawHunk | undefined;
  for (const row of patch.split("\n")) {
    // A hunk's header says how many lines follow, so a line that looks like a header stays a line.
    if (!hunk || (left.before <= 0 && left.after <= 0)) {
      if (row.startsWith("\\")) {
        const last = hunk?.lines.at(-1);
        if (last) last.last = true;
        continue;
      }
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (!at) continue;
      left = { before: Number(at[2] ?? 1), after: Number(at[4] ?? 1) };
      hunk = { before: Number(at[1]), after: Number(at[3]), lines: [] };
      hunks.push(hunk);
      continue;
    }
    if (row.startsWith("\\")) {
      const last = hunk.lines.at(-1);
      if (last) last.last = true;
      continue;
    }
    const kind = KINDS[row.charAt(0)];
    if (!kind) continue;
    hunk.lines.push({ kind, text: row.slice(1) });
    if (kind !== "added") left.before -= 1;
    if (kind !== "deleted") left.after -= 1;
  }
  return hunks;
}

/** One line as it is shown: cut to its length, then each hidden character marked. */
function shownLine(line: RawLine, windowsEnds: boolean): ChangeLine {
  const text = windowsEnds && line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
  let end = Math.min(text.length, CHANGE_LINE_LENGTH);
  // Never between the halves of one character.
  if (end < text.length && /[\ud800-\udbff]/.test(text.charAt(end - 1))) end -= 1;
  return {
    kind: line.kind,
    text: markHidden(text.slice(0, end)),
    ...(end < text.length ? { cut: text.length - end } : {}),
    ...(line.last ? { last: true as const } : {}),
  };
}

/**
 * The page of a file's lines that starts at its line `from`, counted across
 * its hunks, and where the next one starts. The pages in order hold every
 * line once.
 */
export function linesPage(
  hunks: readonly RawHunk[],
  from: number,
): { hunks: ChangeHunk[]; next: number | null } {
  // A file whose every line ends the Windows way reads as any other; where
  // only some do, the ends are what changed, so they show.
  const windowsEnds = hunks.every((hunk) =>
    hunk.lines.every((line) => line.text.endsWith("\r") || line.last),
  );
  const page: ChangeHunk[] = [];
  let place = 0;
  let taken = 0;
  let characters = 0;
  for (const hunk of hunks) {
    if (place + hunk.lines.length <= from) {
      place += hunk.lines.length;
      continue;
    }
    let { before, after } = hunk;
    let into: ChangeHunk | undefined;
    for (const line of hunk.lines) {
      if (place >= from) {
        if (taken >= CHANGE_LINES_PAGE || (taken > 0 && characters >= CHANGE_PAGE_CHARACTERS))
          return { hunks: page, next: place };
        if (!into) {
          into = { before, after, lines: [] };
          page.push(into);
        }
        const shown = shownLine(line, windowsEnds);
        into.lines.push(shown);
        taken += 1;
        characters += shown.text.length;
      }
      if (line.kind !== "added") before += 1;
      if (line.kind !== "deleted") after += 1;
      place += 1;
    }
  }
  return { hunks: page, next: null };
}

/** Git's patch of one file of a change, compared as the count compares it (`CHANGE_DIFF`). */
export function filePatch(
  repoDir: string,
  base: string,
  head: string,
  file: Pick<FileChange, "path" | "from">,
): Promise<string> {
  return git(
    repoDir,
    [
      "-c",
      "diff.suppressBlankEmpty=false",
      "diff",
      "--patch",
      "--unified=3",
      "--inter-hunk-context=0",
      "--no-color",
      "--submodule=short",
      ...CHANGE_DIFF,
      base,
      head,
      "--",
      ...(file.from !== undefined ? [file.from] : []),
      file.path,
    ],
    { trim: false, env: { GIT_LITERAL_PATHSPECS: "1" } },
  );
}
