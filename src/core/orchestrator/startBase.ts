import {
  CUSTOM_BASE_UNSUPPORTED_REFUSAL,
  effectiveBaseBranch,
  needsBaseBranchAsk,
  taskSupportsCustomBaseBranch,
} from "@shared/baseBranch";
import { preparedPublicationRemote } from "@shared/contributions";
import type { RepoView } from "@shared/repos";
import type { Forge, ForgeChange } from "../forge";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { taskRemoteName } from "../workspace/git";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { installMovedTaskBase } from "../workspace/taskBranches";
import type { DispatchBase, TaskWorkspace, WorkspaceService } from "../workspace/workspaceService";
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
 * The tracking ref (`refs/remotes/<remote>/<base>`) that local review, proof intake,
 * review carry, approval readings, and line counts measure a custom-base task against,
 * or undefined when the task targets the repository's default branch.
 */
export function taskReviewBaseRef(
  record:
    | Partial<
        Pick<TaskRecord, "branch" | "worktreeDir" | "startedAt" | "kind" | "shape" | "delivery">
      >
    | undefined,
  repo:
    | Partial<Pick<RepoView, "kind" | "delivery" | "origin" | "host" | "workingBranch">>
    | undefined,
): string | undefined {
  const custom = effectiveBaseBranch(record, repo);
  if (!custom) return undefined;
  const remoteName =
    preparedPublicationRemote(record) && record?.branch ? taskRemoteName(record.branch) : "origin";
  return `refs/remotes/${remoteName}/${custom}`;
}

/**
 * Stamps the authoritative prepared base (`branch: string | null`) onto the task shape
 * once at initial preparation so later project setting edits or retries cannot redirect
 * already-prepared work. When the chosen branch matches `defaultBranch`, it is normalized
 * to `null` (repository default) so batching, checks, cards, and merge all agree.
 */
export function stampResolvedBase(
  tasks: TaskService,
  taskId: string,
  record: TaskRecord | undefined,
  branch: string | undefined,
  sha: string | undefined,
  superseded: boolean,
  defaultBranch?: string,
): void {
  if (superseded || !sha || record?.shape?.resolved_base) return;
  const resolvedBranch = branch && (!defaultBranch || branch !== defaultBranch) ? branch : null;
  tasks.placement.recordShape(
    taskId,
    {
      resolved_base: { branch: resolvedBranch, sha },
    },
    record?.difficulty ?? null,
  );
}

/**
 * Resolves the custom base branch — comparing against the publication route's host
 * default branch (`readHostDefaultBranch`) rather than local `origin/HEAD`, and keeping
 * the explicit branch whenever the host default cannot be read — and returns a stamper
 * that locks the authoritative prepared base once the working copy is acquired.
 */
export async function prepareStartBase(
  tasks: TaskService,
  repos: RepoRegistry | undefined,
  taskId: string,
  record: TaskRecord | undefined,
  repoId: string | null,
  superseded: boolean,
  repoDir?: string,
  readHostDefaultBranch?: (
    record: TaskRecord | undefined,
    repo: RepoView,
    repoDir: string,
  ) => Promise<string | undefined>,
): Promise<{
  customBase: string | undefined;
  expectedOrigin: string | undefined;
  stamp: (sha?: string, recoveredBranch?: string) => void;
}> {
  const repo = repoId ? repos?.get(repoId) : undefined;
  const rawCustomBase = customBaseForStart(record, repoId, repos, superseded);
  const hostDefault =
    rawCustomBase && repo && repoDir && readHostDefaultBranch
      ? await readHostDefaultBranch(record, repo, repoDir).catch(() => undefined)
      : undefined;
  const defaultBranch = hostDefault?.trim() || undefined;
  const customBase =
    rawCustomBase && defaultBranch && rawCustomBase === defaultBranch ? undefined : rawCustomBase;
  return {
    customBase,
    expectedOrigin: repo?.origin ?? undefined,
    stamp: (sha, recoveredBranch) =>
      stampResolvedBase(
        tasks,
        taskId,
        record,
        recoveredBranch ?? customBase,
        sha,
        superseded,
        defaultBranch,
      ),
  };
}

/**
 * Creates a home working copy for a moved task and restores its persisted custom
 * base marks from `record.shape.resolved_base` without refusing already-home branches.
 */
export async function prepareMovedHomeWorktree(
  workspace: WorkspaceService,
  taskId: string,
  record: TaskRecord,
  out: { repoDir: string; head: string; branch: string },
): Promise<TaskWorkspace> {
  const remote = preparedPublicationRemote(record);
  const copy = await workspace.createTaskWorktree(
    taskId,
    out.repoDir,
    { headSha: out.head },
    remote,
    out.branch,
  );
  await installMovedTaskBase(
    out.repoDir,
    copy.branch,
    record.shape?.resolved_base,
    Boolean(remote),
  );
  return copy;
}

/**
 * Looks up an open change on `branch` bound to `expectedBase` when set,
 * throwing if the open change targets another or unknown branch.
 */
export async function readTargetedChange(
  forge: Pick<Forge, "changeFor">,
  branch: string,
  expectedBase: string | undefined,
  changeNoun: string,
): Promise<ForgeChange | null> {
  const found =
    (expectedBase ? await forge.changeFor(branch, expectedBase) : null) ??
    (await forge.changeFor(branch));
  if (found && expectedBase && (!found.base || found.base !== expectedBase)) {
    throw new Error(
      `The open ${changeNoun} for ${branch} targets ${found.base ?? "an unknown branch"}, not ${expectedBase}. Publication stops rather than updating another target.`,
    );
  }
  return found;
}
