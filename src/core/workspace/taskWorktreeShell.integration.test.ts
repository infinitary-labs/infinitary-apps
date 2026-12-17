import { mkdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";
import {
  checkedTaskWorktree,
  openTaskWorktreeShell,
  taskWorktreeShellEligibility,
} from "./taskWorktreeShell";

// SCR-27 asks for a shell only in the current verified local task worktree.
it("accepts a linked worktree with spaces and refuses closed, moved, remote and wrong-branch tasks", async () => {
  const parent = scratchDir("worktree shell ");
  const repo = join(parent, "project");
  const worktree = join(parent, "task worktree");
  mkdirSync(repo);
  await git(repo, ["init"]);
  await git(repo, ["commit", "--allow-empty", "-m", "test: initial fixture"]);
  await git(repo, ["worktree", "add", "-b", "inf/example", worktree]);
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("This test needs a Unix user identity");
  const canonical = realpathSync(worktree);
  const task = {
    id: "task-id",
    kind: "work" as const,
    status: "active" as const,
    repoId: "repo-id",
    repoDir: repo,
    worktreeDir: worktree,
    branch: "inf/example",
    workspaceState: "present" as const,
    deviceId: null,
    shape: null,
  };
  const sources = {
    task: () => task,
    repo: () => ({ kind: "project", path: repo }),
    copy: async (candidate: { deviceId?: string | null }) => (candidate.deviceId ? null : worktree),
    uid,
    consoleUid: async () => uid,
  };
  const info = statSync(worktree);
  expect(await checkedTaskWorktree(task.id, sources)).toEqual({
    path: canonical,
    device: info.dev,
    inode: info.ino,
  });
  for (const changes of [
    { id: "different-task" },
    { status: "done" as const },
    { deviceId: "remote" },
    { branch: "inf/other" },
    { workspaceState: "removed" as const },
    { repoDir: worktree },
  ]) {
    expect(
      await checkedTaskWorktree(task.id, { ...sources, task: () => ({ ...task, ...changes }) }),
    ).toBeUndefined();
  }
  for (const folder of [repo, join(parent, "missing task worktree")]) {
    expect(
      await checkedTaskWorktree(task.id, { ...sources, copy: async () => folder }),
    ).toBeUndefined();
  }
  expect(
    await checkedTaskWorktree(task.id, { ...sources, consoleUid: async () => uid + 1 }),
  ).toBeUndefined();
  const remote = { ...task, id: "remote-task", deviceId: "remote" };
  expect(
    await taskWorktreeShellEligibility([task, remote], {
      ...sources,
      task: (id) => (id === remote.id ? remote : task),
    }),
  ).toEqual([
    { taskId: task.id, availability: "available" },
    { taskId: remote.id, availability: "unavailable" },
  ]);
  const opened: string[] = [];
  const open = async (path: string) => {
    opened.push(path);
    return true;
  };
  await openTaskWorktreeShell(task.id, sources, open);
  expect(opened).toEqual([canonical]);
  opened.length = 0;
  let activationReads = 0;
  expect(
    await openTaskWorktreeShell(
      task.id,
      {
        ...sources,
        task: () => (++activationReads === 1 ? task : { ...task, status: "done" as const }),
      },
      open,
    ),
  ).toBe(false);
  expect(opened).toEqual([]);
  let reads = 0;
  expect(
    await checkedTaskWorktree(task.id, {
      ...sources,
      task: () => (++reads === 1 ? task : { ...task, status: "done" as const }),
    }),
  ).toBeUndefined();

  let closed = false;
  let copyReads = 0;
  expect(
    await checkedTaskWorktree(task.id, {
      ...sources,
      task: () => (closed ? { ...task, status: "done" as const } : task),
      copy: async () => {
        if (++copyReads === 1) closed = true;
        return worktree;
      },
    }),
  ).toBeUndefined();

  let branchReads = 0;
  expect(
    await checkedTaskWorktree(task.id, {
      ...sources,
      copy: async () => {
        if (++branchReads === 1) await git(worktree, ["checkout", "-b", "inf/reused"]);
        return worktree;
      },
    }),
  ).toBeUndefined();
  await git(worktree, ["checkout", "inf/example"]);

  const otherRepo = join(parent, "other project");
  mkdirSync(otherRepo);
  await git(otherRepo, ["init"]);
  await git(otherRepo, ["commit", "--allow-empty", "-m", "test: other project fixture"]);
  await git(repo, ["worktree", "remove", worktree]);
  await git(otherRepo, ["worktree", "add", "-b", "inf/example", worktree]);
  expect(await checkedTaskWorktree(task.id, sources)).toBeUndefined();
  expect(await openTaskWorktreeShell(task.id, sources, open)).toBe(false);
  expect(opened).toEqual([]);
});
