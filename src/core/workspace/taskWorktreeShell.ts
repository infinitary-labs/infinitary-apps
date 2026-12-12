import { realpath, stat } from "node:fs/promises";
import type { TaskRecord } from "../storage/taskRecords";
import { git } from "./git";

/** The private facts needed to verify a task's working copy; never sent to a panel. */
type ShellTask = Pick<
  TaskRecord,
  | "id"
  | "kind"
  | "status"
  | "repoId"
  | "repoDir"
  | "branch"
  | "workspaceState"
  | "deviceId"
  | "shape"
>;

type Repository = { kind: string; path: string };
export type WorktreeShellSources = {
  task: (id: string) => ShellTask | undefined;
  repo: (id: string) => Repository | undefined;
  copy: (task: ShellTask) => Promise<string | null>;
  uid: number;
  consoleUid: () => Promise<number>;
};

/** A checked path stays in the host; a caller must verify it again before opening. */
export type CheckedWorktree = { path: string; device: number; inode: number };
export type WorktreeShellEligibility = {
  taskId: string;
  availability: "available" | "unavailable";
};

export async function taskWorktreeShellEligibility(
  tasks: readonly ShellTask[],
  sources: WorktreeShellSources,
): Promise<WorktreeShellEligibility[]> {
  const rows: WorktreeShellEligibility[] = [];
  for (const task of tasks) {
    if (task.kind !== "work" || task.status !== "active") continue;
    rows.push({
      taskId: task.id,
      availability: (await checkedTaskWorktree(task.id, sources)) ? "available" : "unavailable",
    });
  }
  return rows;
}

export async function openTaskWorktreeShell(
  id: string,
  sources: WorktreeShellSources,
  open: (path: string) => Promise<boolean>,
): Promise<boolean> {
  const before = await checkedTaskWorktree(id, sources);
  if (!before) return false;
  const current = await checkedTaskWorktree(id, sources);
  if (
    !current ||
    current.path !== before.path ||
    current.device !== before.device ||
    current.inode !== before.inode
  )
    return false;
  return open(current.path);
}

export async function checkedTaskWorktree(
  id: string,
  sources: WorktreeShellSources,
): Promise<CheckedWorktree | undefined> {
  try {
    const task = sources.task(id);
    if (
      task?.kind !== "work" ||
      task.id !== id ||
      task.status !== "active" ||
      task.workspaceState !== "present" ||
      task.shape?.computer_move ||
      !task.repoId ||
      !task.branch ||
      !task.repoDir ||
      (await sources.consoleUid()) !== sources.uid
    )
      return undefined;
    const repo = sources.repo(task.repoId);
    if (repo?.kind !== "project") return undefined;
    const folder = await sources.copy(task);
    if (!folder) return undefined;
    const repoPath = await realpath(repo.path);
    const recordedRepo = await realpath(task.repoDir);
    const worktree = await realpath(folder);
    if (repoPath !== recordedRepo || repoPath === worktree) return undefined;
    const info = await stat(worktree);
    if (!info.isDirectory() || info.uid !== sources.uid) return undefined;
    const root = await realpath(await git(worktree, ["rev-parse", "--show-toplevel"]));
    if (root !== worktree) return undefined;
    const branch = await git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (branch !== task.branch) return undefined;
    const list = await git(repoPath, ["worktree", "list", "--porcelain", "-z"], { trim: false });
    const entries = list.split("\0\0").filter(Boolean);
    const match = entries.slice(1).find((entry) => {
      const fields = entry.split("\0");
      // i18n-exempt: git's porcelain field names are protocol bytes, not display text.
      return (
        fields.includes(`worktree ${worktree}`) && fields.includes(`branch refs/heads/${branch}`)
      );
    });
    if (!match) return undefined;
    const finalInfo = await stat(worktree);
    if (finalInfo.dev !== info.dev || finalInfo.ino !== info.ino || finalInfo.uid !== sources.uid)
      return undefined;
    const latest = sources.task(id);
    const latestRepo = sources.repo(task.repoId);
    if (
      latest?.status !== "active" ||
      latest.id !== id ||
      latest.kind !== "work" ||
      latest.workspaceState !== "present" ||
      latest.shape?.computer_move ||
      latest.repoId !== task.repoId ||
      latest.repoDir !== task.repoDir ||
      latest.deviceId !== task.deviceId ||
      latest.branch !== task.branch ||
      latestRepo?.path !== repo.path ||
      latestRepo.kind !== "project"
    )
      return undefined;
    const latestFolder = await sources.copy(latest);
    if (!latestFolder || (await realpath(latestFolder)) !== worktree) return undefined;
    if ((await git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"])) !== task.branch)
      return undefined;
    const latestList = await git(repoPath, ["worktree", "list", "--porcelain", "-z"], {
      trim: false,
    });
    if (!latestList.split("\0\0").slice(1).includes(match)) return undefined;
    if ((await sources.consoleUid()) !== sources.uid) return undefined;
    const lastInfo = await stat(worktree);
    const lastTask = sources.task(id);
    const lastRepo = sources.repo(task.repoId);
    if (
      lastInfo.dev !== info.dev ||
      lastInfo.ino !== info.ino ||
      lastInfo.uid !== sources.uid ||
      lastTask?.kind !== "work" ||
      lastTask.id !== id ||
      lastTask.status !== "active" ||
      lastTask.workspaceState !== "present" ||
      lastTask.shape?.computer_move ||
      lastTask.deviceId !== task.deviceId ||
      lastTask.repoId !== task.repoId ||
      lastTask.repoDir !== task.repoDir ||
      lastTask.branch !== task.branch ||
      lastRepo?.path !== repo.path ||
      lastRepo.kind !== "project"
    )
      return undefined;
    return { path: worktree, device: info.dev, inode: info.ino };
  } catch {
    return undefined;
  }
}
