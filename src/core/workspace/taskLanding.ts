import type { LocalMergeWay } from "@shared/localMergeWay";
import { git, gitFailure } from "./git";
import {
  checkedOutAt,
  type LocalLanding,
  landBesideFolder,
  landInFolder,
  landingBranch,
  type RewritingWay,
  rewriteFor,
} from "./localLand";
import type { MergeSigner } from "./signedMerge";
import { bringTaskBranch, checkOutClone, giveToClone, syncTaskClone } from "./taskClone";
import { taskCloneAt } from "./taskCloneFile";
import type { TaskWorkspace } from "./workspaceService";

export type LandingChoices = {
  workingBranch?: (repoDir: string, taskId?: string) => string | null | undefined;
  localMergeWay?: (repoDir: string) => LocalMergeWay | null | undefined;
};

export type AuthoredWorkspace = TaskWorkspace & {
  authored?: { head: string; subject: string; body: string };
};

export type Landed = { mode: "fast-forward" | "merge"; into: string; landed?: LocalLanding };

/** `WorkspaceService.landTaskWork`, once this repository's turn has come. */
export async function landTaskWorkNow(
  choices: LandingChoices,
  workspace: AuthoredWorkspace,
  signer: MergeSigner,
  beforeDispatch?: (head?: string) => string | undefined,
): Promise<Landed> {
  const { repoDir, branch, cwd, authored } = workspace;
  await bringTaskBranch(cwd);
  const head = await git(repoDir, ["rev-parse", `${branch}^{commit}`]);
  const current = await git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(
    () => "",
  );
  const into = await landingBranch(
    repoDir,
    choices.workingBranch?.(repoDir, workspace.taskId || undefined),
  );
  if (!into) throw new Error("The repository is on a detached HEAD; check out a branch first.");
  const target = await git(repoDir, ["rev-parse", `refs/heads/${into}^{commit}`]);
  const base = await git(repoDir, ["merge-base", target, head]);

  const check = () => {
    const refusal = beforeDispatch?.(head);
    if (refusal) throw new Error(refusal);
  };
  if (authored && authored.head !== head)
    throw new Error("The local branch changed after its story was checked.");
  // A branch already in, merged by hand (#1074), lands with nothing to
  // write: a merge commit beside the folder would add an empty one. It
  // names nothing landed, since this land brought no commit in.
  if (base === head) {
    check();
    return { mode: "fast-forward", into };
  }
  const way = choices.localMergeWay?.(repoDir) ?? "merge";
  const message = authored
    ? [authored.subject, authored.body].filter(Boolean).join("\n\n")
    : await unstoriedMessage(way, repoDir, target, head);
  const input = { repoDir, branch, into, target, head, message, signer, check };
  const inFolder = into === current;
  if (way === "merge") {
    const { mode, landed } = inFolder
      ? await landInFolder({ ...input, base })
      : await landBesideFolder(input);
    return { mode, into, landed };
  }
  const rewritten = await rewriteFor(way, { ...input, base, inFolder, cwd });
  if (!rewritten) {
    check();
    await moveTaskBranch({ repoDir, branch, cwd, from: head, to: target });
    return { mode: "fast-forward", into };
  }
  // The rewritten head descends from `target`, so both landings fast-forward.
  const onto = { ...input, head: rewritten };
  const { mode, landed } = inFolder
    ? await landInFolder({ ...onto, base: target })
    : await landBesideFolder(onto);
  await moveTaskBranch({ repoDir, branch, cwd, from: head, to: rewritten });
  return { mode, into, landed };
}

/** A squash leaves the task's commits out of history, so without a story their subjects speak for it. */
async function unstoriedMessage(
  way: LocalMergeWay | RewritingWay,
  repoDir: string,
  target: string,
  head: string,
): Promise<string> {
  // i18n-exempt: a commit message, in the repository's own history.
  const general = "integrate task work";
  if (way !== "squash") return general;
  const subjects = (
    await git(repoDir, ["log", "--reverse", "--no-merges", "--format=%s", `${target}..${head}`])
  )
    .split("\n")
    .filter(Boolean);
  if (subjects.length < 2) return subjects[0] ?? general;
  return `${general}\n\n${subjects.map((subject) => `- ${subject}`).join("\n")}`;
}

/**
 * Points the task's branch at the commit that now holds its work, so that work
 * reads as landed; a worktree or a clone holding the branch follows. The work
 * has landed by now, so a branch that moved on or cannot move is left and only
 * noted.
 */
async function moveTaskBranch(input: {
  repoDir: string;
  branch: string;
  cwd: string;
  from: string;
  to: string;
}): Promise<void> {
  const { repoDir, branch, cwd, from, to } = input;
  const move = () =>
    // i18n-exempt: the reflog's line, read only through git.
    git(repoDir, [
      "update-ref",
      "-m",
      `infinitary: landed ${branch}`,
      `refs/heads/${branch}`,
      to,
      from,
    ]);
  try {
    if (taskCloneAt(cwd)) {
      if ((await git(cwd, ["rev-parse", `refs/heads/${branch}`])) !== from) return;
      // The clone first: a project branch moved alone reads as someone else's at the next sync.
      await giveToClone(cwd, [to]);
      await checkOutClone(cwd, branch, to);
      await move();
      await syncTaskClone(cwd);
      return;
    }
    const holder = await checkedOutAt(repoDir, branch);
    if (holder && (await git(holder, ["rev-parse", "HEAD"])) === from)
      await git(holder, ["reset", "--keep", "--quiet", to]);
    else if (!holder) await move();
  } catch (caught) {
    console.warn(`[workspace] ${branch} stays where it was: ${gitFailure(caught)}`);
  }
}
