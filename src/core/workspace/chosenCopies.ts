import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";
import { kindAt } from "../files/noFollow";
import {
  copyMarkOf,
  type LinkedCopy,
  linkedCopyAt,
  repairRelocatedCopy,
  writeCopyMark,
} from "./copyPlaces";
import { gitFolderOf, withWorktreeFiles } from "./git";
import { taskBranches, taskOfBranch } from "./taskBranches";
import { taskCloneAt } from "./taskCloneFile";
import { pathExists, repositoryOf, worktreeAdmin } from "./worktreeLink";

export type TaskCopyClaim = {
  repo: string;
  cwd: string;
  taskId: string;
  dataDir: string;
  recordedBranch?: string;
};

export type CopyOwnership =
  | { kind: "vacant" | "plain" | "other" | "clone" }
  | { kind: "stranded"; repository: string }
  | { kind: "linked"; copy: LinkedCopy; data: string; mark: "missing" | "current" };

/** Admits a copy's ownership only; branch, edits and interrupted checkout recovery still decide its use. */
export async function copyOwnership(claim: TaskCopyClaim): Promise<CopyOwnership> {
  const { repo, cwd, taskId, dataDir, recordedBranch } = claim;
  const at = await kindAt(cwd);
  if (!at) return { kind: "vacant" };
  if (at !== "folder") return { kind: "other" };
  const gitFile = await kindAt(join(cwd, ".git"));
  if (!gitFile) return { kind: "plain" };
  if (gitFile === "folder") {
    const clone = taskCloneAt(cwd);
    if (clone?.taskId === taskId && (await canonical(clone.repoDir)) === (await realpath(repo)))
      return { kind: "clone" };
    return { kind: "other" };
  }
  if (gitFile !== "file") return { kind: "other" };
  const admin = await worktreeAdmin(cwd);
  if (admin && !(await pathExists(repositoryOf(admin))))
    return { kind: "stranded", repository: repositoryOf(admin) };
  const copy = await linkedCopyAt(cwd, await gitFolderOf(repo));
  if (!copy) return { kind: "other" };
  const data = await realpath(dataDir);
  const mark = await copyMarkOf(copy, { task: taskId, path: copy.path, data });
  if (mark === "other") return { kind: "other" };
  if (mark === "missing") {
    const [managed, handedOver] = await Promise.all([
      canonical(join(dataDir, "worktrees")),
      canonical(join(dataDir, "work", "worktrees")),
    ]);
    const expectedPath = [managed, handedOver].some(
      (parent) => parent && join(parent, taskId) === copy.path,
    );
    if (!expectedPath && (!recordedBranch || (await taskOfBranch(repo, recordedBranch)) !== taskId))
      return { kind: "other" };
  }
  return { kind: "linked", copy, data, mark };
}

export async function recoverRelocatedTaskCopy(
  claim: TaskCopyClaim,
  branch: string,
): Promise<void> {
  const { repo, cwd, taskId, dataDir } = claim;
  await withWorktreeFiles(repo, "repair-relocated-task-copy", async (common) => {
    if ((await kindAt(cwd)) !== "folder") return;
    await repairRelocatedCopy(
      { task: taskId, path: await realpath(cwd), data: await realpath(dataDir) },
      common,
      branch,
    );
  });
}

/** Runs in the repository's worktree-file turn, before a prune can discard another task's staged index. */
export async function recoverRelocatedProjectCopies(
  repo: string,
  common: string,
  dataDir: string,
  pending: ReadonlySet<string>,
): Promise<void> {
  const data = await realpath(dataDir);
  for (const { taskId, branch } of await taskBranches(repo)) {
    if (!pending.has(taskId)) continue;
    const path = join(data, "worktrees", taskId);
    if ((await kindAt(path)) !== "folder" || (await realpath(path)) !== path) continue;
    await repairRelocatedCopy({ task: taskId, data, path }, common, branch);
  }
}

export function refuseUnconfirmedCopy(copy: string): never {
  throw new SaidError(saidPart("projectsCopyUnconfirmed", { copy }));
}

/** Re-read ownership under the Git file queue before persisting a receipt for an admitted copy. */
export async function markTaskCopy(claim: TaskCopyClaim): Promise<void> {
  await withWorktreeFiles(claim.repo, "mark-task-copy", async () => {
    const reading = await copyOwnership(claim);
    if (reading.kind === "clone") return;
    if (reading.kind !== "linked") refuseUnconfirmedCopy(claim.cwd);
    if (reading.mark === "missing")
      await writeCopyMark(reading.copy, {
        task: claim.taskId,
        path: reading.copy.path,
        data: reading.data,
      });
  });
}

function canonical(path: string): Promise<string | null> {
  return realpath(path).catch(() => null);
}
