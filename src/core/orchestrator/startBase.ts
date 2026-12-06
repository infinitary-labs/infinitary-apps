import { effectiveBaseBranch } from "@shared/baseBranch";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { DispatchBase, WorkspaceService } from "../workspace/workspaceService";
import { branchFromSource } from "./workShape";

/**
 * The commit a branching task's working copy starts at, or undefined when
 * it names none. A task with no project (`repoDir` undefined) branches in
 * the default workspace, where its source's branch and kept ref live.
 */
export async function resolveBranchFromBase(
  tasks: TaskService,
  workspace: WorkspaceService,
  record: TaskRecord | undefined,
  repoDir: string | undefined,
): Promise<{ base?: DispatchBase; fromSource: boolean }> {
  if (!record) return { fromSource: false };
  const repo = async () => repoDir ?? (await workspace.ensureDefaultRepo());
  // A part that starts at an earlier part's approval begins on the version
  // the captain approved, before it merges (docs/task-graph.md).
  const approved = tasks.graph.approvedBase(record);
  if (approved) {
    const base = await workspace.approvedBaseAt(await repo(), approved.head, approved.branch);
    tasks.placement.setBuiltOn(record.id, {
      task: approved.task.key || approved.task.id,
      branch: approved.branch,
      head: approved.head,
    });
    return { base, fromSource: false };
  }
  const ref = record.shape?.branch_from;
  if (!ref) return { fromSource: false };
  const source = branchFromSource(tasks, ref, record.repoId, record.id);
  if ("refused" in source) throw new Error(source.refused);
  return { base: await workspace.baseAt(await repo(), source.ref), fromSource: true };
}

/** Custom base branch when no exact commit, approved base or branch_from supersedes it. */
export function customBaseForStart(
  record: TaskRecord | undefined,
  repoId: string | null,
  repos: RepoRegistry | undefined,
  superseded: boolean,
): string | undefined {
  return superseded
    ? undefined
    : effectiveBaseBranch(record, repoId ? repos?.get(repoId) : undefined);
}

/** Stamps the resolved custom base branch and starting commit onto the task shape. */
export function stampResolvedBase(
  tasks: TaskService,
  taskId: string,
  record: TaskRecord | undefined,
  branch: string | undefined,
  sha: string | undefined,
): void {
  if (branch && sha)
    tasks.placement.recordShape(
      taskId,
      { resolved_base: { branch, sha } },
      record?.difficulty ?? null,
    );
}
