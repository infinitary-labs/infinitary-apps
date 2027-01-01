import type { StagedChangePresentation } from "@shared/changePresentation";
import type { CheckedOut } from "@shared/workCopies";

/** What the project says of a story's Before base, read beside its version. */
export type StartingCommit = "descends" | "missing" | "unrelated" | "unread";
type ReadStartingCommit = (taskId: string, base: string, head: string) => Promise<StartingCommit>;
type ReadPatchBaseGuard = (
  taskId: string,
  branch: string | undefined,
  base: string,
  head: string,
) => Promise<(() => boolean) | undefined>;

export type StoryBaseReads = {
  startsFrom?: ReadStartingCommit;
  patchBaseGuard?: ReadPatchBaseGuard;
  checkout?: (taskId: string) => Promise<Pick<CheckedOut, "branch" | "head"> | undefined>;
};

/** The original Before evidence and the live patch range have different boundaries. */
export async function checkStoryBases(
  taskId: string,
  branch: string | undefined,
  { base, head, patchBase }: Pick<StagedChangePresentation, "base" | "head" | "patchBase">,
  priorBase: string | undefined,
  { startsFrom, patchBaseGuard }: StoryBaseReads,
): Promise<(() => boolean) | undefined> {
  if (patchBase !== undefined) {
    if (priorBase !== base)
      throw new Error("Use patchBase only on a replacement that keeps the original Before base.");
    const stillCurrent = await patchBaseGuard?.(taskId, branch, patchBase, head);
    if (!stillCurrent)
      throw new Error(
        "The committed version must descend from patchBase, the current approved commit of this branch’s prerequisite. Rebase on that commit and prepare the story again.",
      );
    return stillCurrent;
  }
  if (priorBase === base) return undefined;
  // A first base that names no commit is the one exception to keeping it.
  if (priorBase && (await startsFrom?.(taskId, priorBase, head)) !== "missing")
    throw new Error(
      `Keep the original Before base ${priorBase}: every story revision names the starting commit the first one named.`,
    );
  const found = await startsFrom?.(taskId, base, head);
  if (found === "missing")
    throw new Error(
      `The Before base ${base} is not a commit in this project. Give the full id git rev-parse prints for the commit the change started from, then prepare the story again.`,
    );
  if (found === "unrelated")
    throw new Error(
      `The committed version ${head} does not descend from the Before base ${base}. Give the full id of the commit the change started from, such as git merge-base prints against the branch work goes into, then prepare the story again.`,
    );
  return undefined;
}
