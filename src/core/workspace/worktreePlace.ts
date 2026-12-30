import { dirname } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import {
  copyOwnership,
  type MissingManagedCopy,
  prepareRelocatedCopiesForPrune,
  recoverRelocatedTaskCopy,
  refuseUnconfirmedCopy,
  type TaskCopyClaim,
} from "./chosenCopies";
import { git, gitFailure, isGitRepo } from "./git";
import { readBranchHead } from "./reviewRevision";
import { copyToTakeBack, detachedOnBranch, indexMissing } from "./worktreePool";

/**
 * What the folder `cwd` means for a task's working copy made there on
 * `branch` (`createTaskWorktree`), read without changing it: `free` with
 * nothing there; `clear` with a plain leftover folder with no `.git`;
 * `reuse` with a working copy already on `branch`, or for a start
 * at a commit detached on its commit (`detachedOnBranch`, checked out on it
 * again by `attach`), whose branch and files go to `moveTo`, `at`'s commit,
 * when it is still idle at `previousHead`; `take` with a copy a quit left at the task's `own`
 * path before its branch switch, which switches losing nothing
 * (`copyToTakeBack`), its index written first when it has none, and one a
 * quit inside `git worktree add -b` left on `branch` with no index, which
 * holds nothing but its commit's files; else `refused`: the copy has
 * `edits` or other `commits`, the folder holds `other` work, its `ownership`
 * is unconfirmed (a broken link or mismatched mark included), or it is a
 * working copy whose repository is no longer where the copy says (`stranded`,
 * with that repository's git folder), as one is after its project's folder
 * moved: git reads it as no repository, though its work is all there (#1808).
 */
export async function worktreePlace(
  claim: TaskCopyClaim,
  branch: string,
  at: { headSha: string; previousHead?: string } | undefined,
  own: boolean,
): Promise<
  | { place: "free" | "clear"; refused?: undefined }
  | { place: "reuse"; attach?: boolean; moveTo?: string; refused?: undefined }
  | { place: "take"; source: "pool" | "new"; unindexed: boolean; refused?: undefined }
  | { refused: "edits" | "commits" | "other" | "ownership"; place?: undefined }
  | { refused: "stranded"; repository: string; place?: undefined }
> {
  const { repo, cwd } = claim;
  const identity = await copyOwnership(claim);
  if (identity.kind === "vacant") return { place: "free" };
  if (identity.kind === "stranded") return { refused: "stranded", repository: identity.repository };
  if (identity.kind === "other") return { refused: "ownership" };
  if (identity.kind === "plain")
    return at || (await isGitRepo(cwd)) ? { refused: "other" } : { place: "clear" };
  const attach = !(await isMatchingWorktree(cwd, branch));
  // git reads such a copy's every file as untracked and its commit's as deleted, so reusing it would hand over a broken copy.
  if (!attach && (await indexMissing(cwd))) {
    const taken = own ? await copyToTakeBack(cwd, repo, branch) : null;
    return taken ? { place: "take", ...taken } : { refused: "edits" };
  }
  if (!attach || (at && (await detachedOnBranch(cwd, repo, branch)))) {
    if (!at) return { place: "reuse" };
    const head = await readBranchHead(repo, branch);
    if (await git(cwd, ["status", "--porcelain"])) return { refused: "edits" };
    if (head === at.headSha) return { place: "reuse", attach };
    if (!at.previousHead || head !== at.previousHead) return { refused: "commits" };
    return { place: "reuse", attach, moveTo: at.headSha };
  }
  const taken = own ? await copyToTakeBack(cwd, repo) : null;
  if (taken) return { place: "take", ...taken };
  return { refused: "other" };
}

export async function startableWorktreePlace(...args: Parameters<typeof worktreePlace>) {
  const [claim, branch, , own] = args;
  const { cwd } = claim;
  let place = await worktreePlace(...args);
  if (own && (place.refused === "ownership" || place.refused === "stranded")) {
    await recoverRelocatedTaskCopy(claim, branch);
    place = await worktreePlace(...args);
  }
  switch (place.refused) {
    case "edits":
      throw new Error("The working copy has edits; nothing was replaced.");
    case "commits":
      throw new Error("The working copy has other commits; nothing was replaced.");
    case "stranded":
      throw new Error(
        m.projectsFolderCopyStranded({ copy: cwd, folder: dirname(place.repository) }),
      );
    case "ownership":
      return refuseUnconfirmedCopy(cwd);
    case "other":
      throw new Error(`Worktree path ${cwd} exists but is not on ${branch}; refuse to reuse it.`);
    default:
      return place;
  }
}

async function isMatchingWorktree(cwd: string, branch: string): Promise<boolean> {
  try {
    return (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])) === branch;
  } catch {
    return false;
  }
}

export async function pruneWorktrees(
  repoDir: string,
  dataDir: string,
  options: { bestEffort?: boolean; missing?: MissingManagedCopy } = {},
): Promise<void> {
  const prune = git(repoDir, ["worktree", "prune"], {
    beforeWorktreePrune: (common, waiting) =>
      prepareRelocatedCopiesForPrune(repoDir, common, dataDir, waiting, options.missing),
  });
  if (!options.bestEffort) {
    await prune;
    return;
  }
  await prune.catch((error: unknown) => {
    // i18n-exempt: a log line
    console.warn("[workspace] worktree metadata cleanup was unavailable:", gitFailure(error));
  });
}
