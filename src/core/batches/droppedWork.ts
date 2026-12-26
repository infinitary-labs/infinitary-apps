import { git } from "../workspace/git";
import { markedMerge, rebased } from "./stackReplay";

/** Work a parent's approved version dropped that a change would bring back, by file. */
export type DroppedWork = { version: string; files: string[] };

/**
 * The work a change would bring back from an earlier version of the task it
 * was built on (docs/forge.md, "A change rebuilt on an open batch"): its
 * branch started on that version and later merged a newer one, or a batch
 * version that carries it, and git's merge kept what only the earlier one
 * had. That newer version's own approval dropped it, so it must not go in
 * with the change. Undefined where the change brings none of it back, however
 * many earlier versions its branch holds.
 *
 * Each earlier version is merged onto the batch as it stood before the
 * change, which adds exactly what that version had and the batch does not.
 * Taking that out of the batch with the change in it changes nothing where
 * the change holds none of it.
 */
export async function droppedWork(input: {
  repoDir: string;
  /** The change's approved version. */
  head: string;
  /** Every version of the task the change was built on. */
  versions: readonly string[];
  /** Versions the batch holds with their history, whose earlier versions took their work out themselves. */
  without: readonly (string | undefined)[];
  /** The batch so far, which holds that task's approved version. */
  before: string;
  /** The same with the change in it, as a commit or a tree. */
  after: string;
}): Promise<DroppedWork | undefined> {
  const { repoDir, before, after } = input;
  if (input.versions.length === 0) return undefined;
  const known = new Set(input.versions);
  const listed = await git(repoDir, [
    "rev-list",
    input.head,
    ...input.without.flatMap((version) => (version ? [`^${version}`] : [])),
  ]);
  const held = listed.split("\n").filter((commit) => known.has(commit));
  // A version another of them was built on is already in it, with what that one took out left out.
  const latest =
    held.length > 1
      ? (await git(repoDir, ["merge-base", "--independent", ...held])).split("\n")
      : held;
  for (const version of latest) {
    const files = await broughtBack(repoDir, version, before, after);
    if (files.length) return { version, files };
  }
  return undefined;
}

async function broughtBack(
  repoDir: string,
  version: string,
  before: string,
  after: string,
): Promise<string[]> {
  const both = await markedMerge(repoDir, before, version);
  const start = await rebased(repoDir, both.tree, before);
  const without = await markedMerge(
    repoDir,
    await rebased(repoDir, before, start),
    await rebased(repoDir, after, start),
  );
  const differing = await git(
    repoDir,
    ["diff-tree", "-r", "--no-renames", "--name-only", "-z", without.tree, `${after}^{tree}`],
    { trim: false },
  );
  const unclear = new Set(without.clashing);
  const files = new Set(differing.split("\0").filter((path) => path && !unclear.has(path)));
  const clashing = [...new Set([...both.clashing, ...without.clashing])];
  if (clashing.length) {
    const shared = (await git(repoDir, ["merge-base", before, version])).split("\n")[0] as string;
    for (const path of clashing)
      if (
        !files.has(path) &&
        (await linesBroughtBack(repoDir, path, shared, version, before, after))
      )
        files.add(path);
  }
  return [...files].sort();
}

/**
 * Whether a file whose merge clashed brings back a line that version added or
 * takes away again one that version removed, the file itself counted as one,
 * read by how often each line is there: with both sides' edits on the same
 * lines, git cannot say whose is whose.
 */
async function linesBroughtBack(
  repoDir: string,
  path: string,
  shared: string,
  version: string,
  before: string,
  after: string,
): Promise<boolean> {
  const counts = await Promise.all(
    [shared, version, before, after].map((tree) => linesOf(repoDir, tree, path)),
  );
  return [...new Set(counts.flatMap((lines) => [...lines.keys()]))].some((line) => {
    const [was = 0, then = 0, now = 0, next = 0] = counts.map((lines) => lines.get(line));
    return then > was ? then > now && next > now : then < was && then < now && next < now;
  });
}

type Lines = Map<string, number>;

/**
 * Each line of a file with a letter or digit in it, by how often it is
 * there, and an empty one for the file being there at all. What git cannot
 * print, such as a submodule, is the one line that names it.
 */
async function linesOf(repoDir: string, tree: string, path: string): Promise<Lines> {
  const listed = await git(repoDir, ["ls-tree", "-z", "--full-tree", tree, "--", path], {
    env: { GIT_LITERAL_PATHSPECS: "1" },
    trim: false,
  });
  const [, type, object] = /^\d+ (\w+) ([0-9a-f]+)\t/.exec(listed) ?? [];
  if (!object) return new Map();
  const text =
    type === "blob"
      ? await git(repoDir, ["cat-file", "blob", object], { trim: false }).catch((caught) => {
          // One file must not fail the combine every other change waits on.
          if (tooLarge(caught)) return object;
          throw caught;
        })
      : object;
  const counts: Lines = new Map([["", 1]]);
  for (const line of text.split("\n"))
    if (/[\p{L}\p{N}]/u.test(line)) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/** Whether a git call printed more than the app takes from one. */
const tooLarge = (caught: unknown) =>
  (caught as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
