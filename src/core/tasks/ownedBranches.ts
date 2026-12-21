import type { TaskService } from "./taskService";

/**
 * The run watch counts the recorded branch and branches this task opened changes from.
 * Pushes use repository-specific rights from `taskPushBranchesOf` instead.
 */
export function ownedBranches(
  tasks: Pick<TaskService, "get" | "changesFor">,
  taskId: string,
): string[] {
  const task = tasks.get(taskId);
  const declared = tasks
    .changesFor(taskId)
    .filter((change) => change.raisedBy.task === taskId)
    .map((change) => change.head.branch);
  return [...(task?.branch ? [task.branch] : []), ...declared];
}

/** The numbers of the change requests the task opened on its project's host. */
export function ownedChangeNumbers(
  tasks: Pick<TaskService, "changesFor">,
  taskId: string,
): number[] {
  return tasks
    .changesFor(taskId)
    .flatMap((change) =>
      change.raisedBy.task === taskId && change.handle ? [change.handle.number] : [],
    );
}
