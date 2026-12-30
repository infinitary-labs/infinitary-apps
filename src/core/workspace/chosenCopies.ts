import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";
import { kindAt } from "../files/noFollow";
import {
  copyMarkOf,
  entryStillNamesTaskCopy,
  type LinkedCopy,
  linkedCopyAt,
  type RelocatedCopy,
  repairRelocatedCopy,
  writeCopyMark,
} from "./copyPlaces";
import { gitFailure, gitFolderOf, withWorktreeFiles } from "./git";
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

export type MissingManagedCopy = { task: string; branch: string };

/** Reconnects verified siblings in the Git turn, then identifies only the stale entry a fresh start can replace. */
export async function prepareRelocatedCopiesForPrune(
  repo: string,
  common: string,
  dataDir: string,
  waiting: readonly RelocatedCopy[],
  missing?: MissingManagedCopy,
): Promise<string | undefined> {
  const data = await canonical(dataDir);
  if (!data) return;
  const pending = new Set(waiting.map(({ mark }) => mark.task));
  for (const { taskId, branch } of await taskBranches(repo)) {
    if (!pending.has(taskId)) continue;
    const path = join(data, "worktrees", taskId);
    if (
      (await kindAt(path).catch(() => undefined)) !== "folder" ||
      (await canonical(path)) !== path
    )
      continue;
    await repairRelocatedCopy({ task: taskId, data, path }, common, branch).catch(
      (error: unknown) => {
        // i18n-exempt: a workspace log line
        console.warn("[workspace] could not reconnect a copy before pruning:", gitFailure(error));
      },
    );
  }
  if (!missing) return;
  const path = join(data, "worktrees", missing.task);
  if (await kindAt(path)) return;
  const candidates = waiting.filter(({ mark }) => mark.task === missing.task);
  const [copy] = candidates;
  if (
    candidates.length === 1 &&
    copy &&
    (await entryStillNamesTaskCopy(copy, missing.branch, path))
  )
    return copy.entry;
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
