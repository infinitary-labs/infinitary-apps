import { z } from "zod";

/**
 * A git branch name this setting may store: one path, no spaces, no
 * revision markers, and no leading dash. Empty is not a name; the patch
 * sends null to clear the setting.
 */
export function isWorkingBranchName(name: string): boolean {
  if (name.length < 1 || name.length > 250) return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith("."))
    return false;
  if (name.includes("..") || name.includes("@{") || name.includes("//") || name.includes("\\"))
    return false;
  return /^[\p{L}\p{N}._/-]+$/u.test(name);
}

export const workingBranchSchema = z.string().trim().min(1).max(250).refine(isWorkingBranchName, {
  // i18n-exempt: a tool answer, not shown in the window
  message: "Not a branch name.",
});

/**
 * The branch work goes into, reading the host default only when the setting
 * is empty. A failed host read must not stop a project that already named one.
 */
export async function resolvedWorkBranch(
  workingBranch: string | null | undefined,
  hostDefault: () => Promise<string>,
): Promise<string> {
  const name = workingBranch?.trim();
  if (name) return name;
  return hostDefault();
}

/** The two fields a task's shape keeps for its own base branch choice. */
export type TaskBaseShape =
  | { base_branch?: string | null; use_default_base?: boolean | null }
  | null
  | undefined;

/**
 * The branch a task's work goes into: the base branch the task names for
 * itself, else the project's working branch; undefined keeps the host's
 * default branch. A task's own name wins over the project's
 * (docs/forge.md, "A task's own base branch").
 */
export function taskWorkingBranch(
  shape: TaskBaseShape,
  projectBranch: string | null | undefined,
): string | undefined {
  return shape?.base_branch?.trim() || projectBranch?.trim() || undefined;
}

/**
 * The branch `branch` goes into for a task: the task's own base branch only
 * when `branch` is the task's own, else the project's working branch, so a
 * separately selected or stacked change keeps the project's.
 */
export function changeWorkingBranch(
  record: { branch?: string | null; shape?: TaskBaseShape } | null | undefined,
  branch: string | null | undefined,
  projectBranch: string | null | undefined,
): string | undefined {
  return taskWorkingBranch(
    branch && branch === record?.branch ? record.shape : undefined,
    projectBranch,
  );
}

/**
 * The base branch a task names when `change` is the task's own pull request
 * and the newest read of it names another base; undefined when it may go
 * where it was read. A separately selected or stacked change keeps its base.
 */
export function movedOffTaskBase(
  record: { branch?: string | null; shape?: TaskBaseShape } | null | undefined,
  change: { branch?: string | null; base?: string | null },
): string | undefined {
  const own = record?.shape?.base_branch?.trim();
  if (!own || !record?.branch || change.branch !== record.branch) return undefined;
  return change.base && change.base !== own ? own : undefined;
}

/** Why the task's own pull request may not go where the host now reads it. */
export function ownBaseWords(
  label: string,
  base: string | null | undefined,
  ownBase: string,
): string {
  // i18n-exempt: a tool answer served to the crew, not shown in the window
  return `${label} merges into ${base}, not ${ownBase}, the base branch this task names. Change its base back to ${ownBase} where the project lives.`;
}

/**
 * Refuses a write to the task's own pull request while the host reads it on
 * another base than the task names, and binds it to that base for the host's
 * last reread; a contributor's review keeps its own.
 */
export function assertOnTaskBase<
  T extends { branch?: string | null; base?: string | null; destination?: string },
>(record: Parameters<typeof movedOffTaskBase>[0], change: T, label: string): T {
  const moved = movedOffTaskBase(record, change);
  if (moved) throw new Error(ownBaseWords(label, change.base, moved));
  return bindTaskBase(record, change);
}

/**
 * The task's own pull request bound to the base the task names, so the
 * host's last reread before a merge, ready request or description write
 * refuses it once the request targets another branch.
 */
export function bindTaskBase<T extends { branch?: string | null; destination?: string }>(
  record: Parameters<typeof movedOffTaskBase>[0],
  change: T,
): T {
  const own = record?.shape?.base_branch?.trim();
  return own && record?.branch && change.branch === record.branch
    ? { ...change, destination: own }
    : change;
}

/**
 * The project as one task sees it: its working branch replaced by the
 * task's own base branch when the task names one, so every reader of
 * `workingBranch` for that task's change reads the task's choice.
 */
export function withTaskBase<T extends { workingBranch?: string | null }>(
  record: { shape?: TaskBaseShape } | null | undefined,
  repo: T,
): T {
  const own = record?.shape?.base_branch?.trim();
  return own && own !== repo.workingBranch ? { ...repo, workingBranch: own } : repo;
}
