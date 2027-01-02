import type { ChangedFile } from "@shared/changeLines";
import { generatedPaths, git } from "./git";

/**
 * How a change is compared, for its count and its lines alike, so the files
 * always add up to the count (docs/card-authoring.md, "Reading a change's lines").
 */
export const CHANGE_DIFF = [
  // Histogram keeps repetitive regenerated text aligned.
  "--diff-algorithm=histogram",
  "-M",
  "--ignore-submodules=none",
  "--no-ext-diff",
  "--no-textconv",
] as const;

/** One file two commits differ in, as git names it. */
export type FileChange = {
  path: string;
  /** The name it had, when the change renamed it. */
  from?: string;
  /** Git's letter: A, D, M, R or T. */
  status: string;
  modes: readonly [before: string, after: string];
  blobs: readonly [before: string, after: string];
  /** Text lines added and deleted; null for a file git reads as binary. */
  lines: { added: number; deleted: number } | null;
  generated: boolean;
};

/**
 * The files two commits differ in: the written ones in path order, then
 * those the later one's own attributes mark generated, so a change that
 * marks a file it adds counts it as generated.
 */
export async function changedFiles(
  repoDir: string,
  base: string,
  head: string,
): Promise<FileChange[]> {
  const out = await git(
    repoDir,
    ["diff", "--raw", "--no-abbrev", "--numstat", "-z", ...CHANGE_DIFF, base, head],
    { trim: false },
  );
  // With -z every path reads literally. Git names each file once as
  // `:mode mode blob blob status\0path\0`, a rename's old path before its new
  // one, then once more as `plus\tminus\tpath\0`, a rename as
  // `plus\tminus\t\0old\0new\0`.
  const parts = out.split("\0");
  const raw: Omit<FileChange, "lines" | "generated">[] = [];
  const counts = new Map<string, FileChange["lines"]>();
  for (let place = 0; place < parts.length; place += 1) {
    const part = parts[place] as string;
    if (part.startsWith(":")) {
      const [before, after, was, is, status] = part.slice(1).split(" ") as [
        string,
        string,
        string,
        string,
        string,
      ];
      const renamed = /^[RC]/.test(status);
      const first = parts[place + 1] ?? "";
      raw.push({
        path: renamed ? (parts[place + 2] ?? "") : first,
        ...(renamed ? { from: first } : {}),
        status: status.charAt(0),
        modes: [before, after],
        blobs: [was, is],
      });
      place += renamed ? 2 : 1;
      continue;
    }
    const [plus, minus, ...named] = part.split("\t");
    if (plus === undefined || minus === undefined || named.length === 0) continue;
    let path = named.join("\t");
    if (!path) {
      path = parts[place + 2] ?? "";
      place += 2;
    }
    // `-` in both columns is a binary file: no text lines.
    counts.set(path, plus === "-" ? null : { added: Number(plus), deleted: Number(minus) });
  }
  const generated = await generatedPaths(
    repoDir,
    head,
    raw.map((file) => file.path).filter(Boolean),
  );
  const order = (file: FileChange) => (file.generated ? 1 : 0);
  return raw
    .map((file) => ({
      ...file,
      lines: counts.get(file.path) ?? null,
      generated: generated.has(file.path),
    }))
    .sort((a, b) => order(a) - order(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const LINK = "120000";
const SUBMODULE = "160000";
const RUNS = "100755";
const PICTURE = /\.(?:avif|bmp|gif|heic|icns|ico|jpe?g|png|tiff?|webp)$/i;

/** The sizes in bytes of a clone's blobs, asked in one go; one it lacks is left out. */
async function blobSizes(repoDir: string, blobs: readonly string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  if (blobs.length === 0) return sizes;
  // i18n-exempt: a format git reads, never shown to a person
  const said = await git(repoDir, ["cat-file", "--batch-check=%(objectname) %(objectsize)"], {
    input: `${blobs.join("\n")}\n`,
  }).catch(() => "");
  for (const row of said.split("\n")) {
    const [blob, size] = row.split(" ");
    if (blob && size && /^\d+$/.test(size)) sizes.set(blob, Number(size));
  }
  return sizes;
}

/** What a view says of each file: what kind it is, its sizes when it has no lines, and a change of permission. */
export async function describedFiles(
  repoDir: string,
  files: readonly FileChange[],
  shownPath: (path: string) => string,
): Promise<ChangedFile[]> {
  const none = (blob: string) => /^0+$/.test(blob);
  const sizes = await blobSizes(
    repoDir,
    files.flatMap((file) =>
      file.lines || file.modes.includes(SUBMODULE) ? [] : file.blobs.filter((blob) => !none(blob)),
    ),
  );
  return files.map((file): ChangedFile => {
    const [modeBefore, modeAfter] = file.modes;
    const [before, after] = file.blobs.map((blob) => sizes.get(blob));
    const now = file.status === "D" ? modeBefore : modeAfter;
    const kind =
      now === SUBMODULE
        ? "submodule"
        : now === LINK
          ? "link"
          : file.lines
            ? "text"
            : PICTURE.test(file.path)
              ? "picture"
              : "binary";
    return {
      path: shownPath(file.path),
      ...(file.from !== undefined ? { from: shownPath(file.from) } : {}),
      change:
        file.status === "A"
          ? "added"
          : file.status === "D"
            ? "deleted"
            : file.from !== undefined
              ? "renamed"
              : "changed",
      kind,
      added: file.lines?.added ?? 0,
      deleted: file.lines?.deleted ?? 0,
      generated: file.generated,
      ...(before !== undefined ? { sizeBefore: before } : {}),
      ...(after !== undefined ? { sizeAfter: after } : {}),
      ...(file.status !== "A" &&
      file.status !== "D" &&
      (modeBefore === RUNS) !== (modeAfter === RUNS)
        ? { runs: modeAfter === RUNS }
        : {}),
    };
  });
}
