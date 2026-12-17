import { stat } from "node:fs/promises";
import type { ComputerPort } from "../computers/computers";
import { hostPlatform } from "../platform";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "./repoRegistry";
import { taskWorktreeShellEligibility, type WorktreeShellSources } from "./taskWorktreeShell";

export function localWorktreeShellSources(
  tasks: TaskService,
  repos: RepoRegistry,
  computers: ComputerPort,
): WorktreeShellSources {
  return {
    task: (id) => tasks.get(id),
    repo: (id) => repos.get(id),
    copy: async (task) => {
      const computer = computers.at(task.deviceId ?? null);
      if (computer.reach() !== "here") return null;
      return (await computer.copies.shape(task.id)).folder;
    },
    uid: process.getuid?.() ?? -1,
    consoleUid: async () => {
      if (hostPlatform() !== "darwin") return -2;
      return (await stat("/dev/console")).uid;
    },
  };
}

export function localWorktreeShellEligibility(
  tasks: TaskService,
  repos: RepoRegistry,
  computers: ComputerPort,
) {
  return taskWorktreeShellEligibility(
    tasks.list(),
    localWorktreeShellSources(tasks, repos, computers),
  );
}
