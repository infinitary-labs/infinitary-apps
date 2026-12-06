import {
  CUSTOM_BASE_UNSUPPORTED_REFUSAL,
  effectiveBaseBranch,
  needsBaseBranchAsk,
  taskSupportsCustomBaseBranch,
} from "@shared/baseBranch";
import type { RepoView } from "@shared/repos";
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

/**
 * Resolves the custom base branch for a task start, enforcing:
 * - explicit `base_branch` is refused on non-PR / unsupported repos,
 * - projects with `askBaseBranch` hold unanswered change starts,
 * - task-to-task starts (`superseded`) keep their existing start rules.
 */
export function customBaseForStart(
  record: TaskRecord | undefined,
  repoId: string | null,
  repos: RepoRegistry | undefined,
  superseded: boolean,
): string | undefined {
  if (superseded) return undefined;
  const repo = repoId ? repos?.get(repoId) : undefined;
  if (
    record?.shape?.base_branch?.trim() &&
    (!repo || !taskSupportsCustomBaseBranch(record, repo))
  ) {
    throw new Error(CUSTOM_BASE_UNSUPPORTED_REFUSAL);
  }
  if (needsBaseBranchAsk(record, repo)) {
    // i18n-exempt: start hold refusal served to the first mate, never shown directly as UI chrome
    throw new Error(
      "This project asks for a base branch before starting work. Ask which base branch to use, then set base_branch or use_default_base: true and start again.",
    );
  }
  return effectiveBaseBranch(record, repo);
}

/**
 * Stamps the authoritative prepared base (`branch: string | null`) onto the task shape
 * once at initial preparation so later project setting edits or retries cannot redirect
 * already-prepared work. When the chosen custom base differs from the repository's default
 * branch on a batched (`queue-pr`) project, also stamps the existing per-task `direct-pr`
 * delivery choice so cards, checks, and approval stay consistent with direct PR delivery.
 */
export function stampResolvedBase(
  tasks: TaskService,
  taskId: string,
  record: TaskRecord | undefined,
  branch: string | undefined,
  sha: string | undefined,
  superseded: boolean,
  _repo?: Pick<RepoView, "delivery"> | undefined,
  defaultBranch?: string | undefined,
): void {
  if (superseded || !sha || record?.shape?.resolved_base) return;
  const distinctCustom = Boolean(branch && (!defaultBranch || branch !== defaultBranch));
  tasks.placement.recordShape(
    taskId,
    {
      resolved_base: { branch: distinctCustom ? (branch ?? null) : null, sha },
    },
    record?.difficulty ?? null,
  );
}

/**
 * Resolves the custom base branch and returns a stamper that locks the
 * authoritative prepared base once the working copy is acquired.
 */
export function prepareStartBase(
  tasks: TaskService,
  repos: RepoRegistry | undefined,
  taskId: string,
  record: TaskRecord | undefined,
  repoId: string | null,
  superseded: boolean,
): {
  customBase: string | undefined;
  expectedOrigin: string | undefined;
  stamp: (sha?: string, defaultBranch?: string) => void;
} {
  const repo = repoId ? repos?.get(repoId) : undefined;
  const customBase = customBaseForStart(record, repoId, repos, superseded);
  return {
    customBase,
    expectedOrigin: repo?.origin ?? undefined,
    stamp: (sha, defaultBranch) =>
      stampResolvedBase(tasks, taskId, record, customBase, sha, superseded, repo, defaultBranch),
  };
}
