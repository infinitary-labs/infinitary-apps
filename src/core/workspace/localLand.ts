import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { defaultBranchName, resolveCommit } from "./changeReading";
import { git } from "./git";

/**
 * What a local land wrote: the commit the branch it went into stands at
 * now, and the one it stood at before. The land brought in every commit
 * `git rev-list from..sha` names (docs/project-files.md, "Which text runs").
 */
export type LocalLanding = { sha: string; from: string };

/**
 * Lands `head` on the branch `into` of `repoDir` while the folder has
 * another branch checked out (INF-7250's finding 4), never touching the
 * folder's files: the branch moves only from `target`, the commit read
 * (`update-ref` with its old value), never forced, which the caller's rebase
 * of `head` onto `target` has made a fast-forward (`rebaseOnto`). It has
 * refused first when a folder holds `into` (`checkedOutAt`). `check` runs
 * before the write, as the in-folder landing runs it.
 */
export async function landBesideFolder(input: {
  repoDir: string;
  branch: string;
  into: string;
  target: string;
  head: string;
  check: () => void;
}): Promise<{ mode: "fast-forward"; landed: LocalLanding }> {
  const { repoDir, branch, into, target, head } = input;
  // Moving a branch a working copy has checked out would leave that copy's
  // files behind its branch.
  const holder = await checkedOutAt(repoDir, into);
  if (holder)
    throw new Error(
      `${into} is checked out at ${holder}; switch that folder to another branch first.`,
    );
  const ref = `refs/heads/${into}`;
  // i18n-exempt: the reflog's line, read only through git.
  const reason = `infinitary: land ${branch}`;
  input.check();
  await git(repoDir, ["update-ref", "-m", reason, ref, head, target]);
  return { mode: "fast-forward", landed: { sha: head, from: target } };
}

/**
 * The branch a local landing goes into (`landTaskWork`): the working branch when
 * one is set, else the host default when it is a local branch here, else the
 * checked-out branch; empty on a detached HEAD with neither.
 */
export async function landingBranch(
  repoDir: string,
  workingBranch?: string | null,
): Promise<string> {
  const configured = workingBranch?.trim();
  if (configured) {
    if (!(await resolveCommit(repoDir, `refs/heads/${configured}`)))
      throw new Error(m.projectsWorkingBranchMissing({ branch: configured }));
    return configured;
  }
  const named = await defaultBranchName(repoDir);
  if (await resolveCommit(repoDir, `refs/heads/${named}`)) return named;
  return git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
}

/**
 * The head of `branch` once it is in `into`, landed there by hand or by a
 * local landing; undefined while it is not, or when either cannot be read.
 */
export async function headLandedIn(
  repoDir: string,
  branch: string,
  into: string,
): Promise<string | undefined> {
  if (!into) return undefined;
  const ref = `refs/heads/${branch}^{commit}`;
  const head = await git(repoDir, ["rev-parse", "--verify", "--quiet", ref]).catch(() => "");
  return head && (await isAncestor(repoDir, head, `refs/heads/${into}`)) ? head : undefined;
}

/**
 * Refuses a landing into the folder's own checked-out branch while the folder
 * holds work the landing could lose: an edit to a tracked file, or an
 * untracked file where the branch adds a file - the same path, or a folder
 * and a file under one name (#1135). Every other untracked file stays where
 * it is, as git's own fast-forward leaves it; an ignored one git may replace,
 * so it never refuses. The words keep the tracked-edit refusal's opening,
 * which the feed's plain line reads, and name the clashing files.
 */
export async function requireFolderTakesMerge(
  repoDir: string,
  base: string,
  head: string,
): Promise<void> {
  if (await git(repoDir, ["status", "--porcelain", "--untracked-files=no"]))
    throw new Error("The repository has uncommitted changes; commit or stash them first.");
  const untracked = await paths(repoDir, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.length === 0) return;
  const added = await paths(repoDir, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    "-z",
    base,
    head,
  ]);
  // A folder that ignores case, as macOS's does by default, cannot hold two
  // names that differ only in case, so git refuses the landing over either.
  const folded =
    (await git(repoDir, ["config", "--bool", "core.ignorecase"]).catch(() => "")) === "true";
  const key = (path: string) => (folded ? path.toLowerCase() : path);
  const adds = added.map(key);
  const clash = (path: string) =>
    adds.some((add) => add === path || add.startsWith(`${path}/`) || path.startsWith(`${add}/`));
  const inTheWay = untracked.filter((path) => clash(key(path)));
  if (inTheWay.length === 0) return;
  const named = inTheWay.slice(0, 5).join(", ");
  const more = Math.max(0, inTheWay.length - 5);
  throw new Error(
    `The repository has uncommitted changes: the merge would overwrite untracked ${named}${more ? ` and ${more} more` : ""}; move or commit them first.`,
  );
}

async function paths(repoDir: string, args: string[]): Promise<string[]> {
  return (await git(repoDir, args, { trim: false })).split("\0").filter(Boolean);
}

/**
 * The folder of a working copy of `repo` that has `branch` checked out, or
 * undefined when none does. The project's own folder counts too: it reaches
 * here only on another branch, so holding `branch` now means the person
 * switched it during the landing.
 */
export async function checkedOutAt(repo: string, branch: string): Promise<string | undefined> {
  const list = await git(repo, ["worktree", "list", "--porcelain"]).catch(() => "");
  const held = `refs/heads/${branch}`;
  for (const entry of list.split("\n\n")) {
    const lines = entry.split("\n");
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (path && lines.some((line) => line.startsWith("branch ") && line.slice(7) === held))
      return path;
  }
  return undefined;
}

/** The refusal's words; plainProblem reads the line the person sees from their opening. */
// i18n-exempt: an error line matched by plainProblem, which shows the person its catalog words.
export const TASK_WORKTREE_DIRTY_REFUSAL =
  "The task's worktree has uncommitted changes; commit or stash them first.";

/**
 * Replays `branch`'s commits onto `target` and answers the branch's head,
 * `head` itself when it descends from `target` already: in the worktree that
 * holds `branch`, so its files follow the replay, or, when no worktree here
 * holds it (a task that ran on another computer), in a scratch worktree the
 * branch is moved from afterwards. A conflict aborts the rebase, so the
 * branch reads as it did before, and throws the words the landing reports.
 */
export async function rebaseOnto(input: {
  repoDir: string;
  branch: string;
  into: string;
  target: string;
  head: string;
}): Promise<string> {
  const { repoDir, branch, into, target, head } = input;
  if (await isAncestor(repoDir, target, head)) return head;
  const holder = await checkedOutAt(repoDir, branch);
  if (!holder) return replayInScratchWorktree(input);
  const current = await git(holder, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
  if (current !== branch)
    throw new Error(`The task's worktree is on ${current || "no branch"}, not ${branch}.`);
  const dirty = await git(holder, ["status", "--porcelain"]);
  if (dirty) {
    throw new Error(TASK_WORKTREE_DIRTY_REFUSAL);
  }
  try {
    await git(holder, ["rebase", target]);
  } catch (failure) {
    throw await conflictAt(holder, branch, into, failure);
  }
  return git(holder, ["rev-parse", "HEAD"]);
}

async function replayInScratchWorktree(input: {
  repoDir: string;
  branch: string;
  into: string;
  target: string;
  head: string;
}): Promise<string> {
  const { repoDir, branch, into, target, head } = input;
  const scratch = await mkdtemp(join(tmpdir(), "infinitary-land-"));
  try {
    await git(repoDir, ["worktree", "add", "--quiet", "--detach", scratch, head]);
    try {
      await git(scratch, ["rebase", target]);
    } catch (failure) {
      throw await conflictAt(scratch, branch, into, failure);
    }
    const landed = await git(scratch, ["rev-parse", "HEAD"]);
    // The branch follows its replayed commits, so its work reads as landed.
    await git(repoDir, [
      "update-ref",
      "-m",
      // i18n-exempt: the reflog's line, read only through git.
      `infinitary: rebase ${branch}`,
      `refs/heads/${branch}`,
      landed,
      head,
    ]);
    return landed;
  } finally {
    await git(repoDir, ["worktree", "remove", "--force", scratch]).catch(() => {});
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The words for a rebase that stopped: a rebase in progress is aborted and
 * its clashing paths named; one git never started, such as a hook or a lock
 * refusing, keeps the branch as it was and reports git's own first line, so it
 * never reads as a conflict.
 */
async function conflictAt(
  worktree: string,
  branch: string,
  into: string,
  failure: unknown,
): Promise<Error> {
  const paths = await git(worktree, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "");
  const files = paths
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!files.length && !(await rebaseInProgress(worktree)))
    return new Error(
      // i18n-exempt: git's own line for the task's record, never shown as app words.
      `Rebasing ${branch} onto ${into} failed: ${gitFirstLine(failure)}`,
    );
  await git(worktree, ["rebase", "--abort"]).catch(() => {});
  return new Error(
    `Rebasing ${branch} onto ${into} hit a conflict; resolve it manually.${files.length ? ` CONFLICT in ${files.join(", ")}` : ""}`,
  );
}

/** Whether `worktree` holds a rebase git stopped partway, at a conflict or an edit. */
export async function rebaseInProgress(worktree: string): Promise<boolean> {
  for (const state of ["rebase-merge", "rebase-apply"]) {
    const dir = await git(worktree, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      state,
    ]).catch(() => "");
    if (
      dir &&
      (await stat(dir).then(
        () => true,
        () => false,
      ))
    )
      return true;
  }
  return false;
}

/**
 * Git's own first line about a failure: gitProcess writes the command it ran,
 * then what git said, which is the part a person can act on.
 */
function gitFirstLine(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  const lines = message
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  // i18n-exempt: gitProcess's prefix on what git said, matched rather than shown.
  return lines.find((line) => !line.startsWith("Command failed:")) ?? "";
}

async function isAncestor(repo: string, ancestor: string, descendant: string): Promise<boolean> {
  return git(repo, ["merge-base", "--is-ancestor", ancestor, descendant]).then(
    () => true,
    () => false,
  );
}
