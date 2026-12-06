import { z } from "zod";
import { forgeOf, hasChangeRequests } from "./forge";
import { deliveryForRecord, opensPullRequest, type RepoDelivery, type RepoView } from "./repos";

/**
 * A custom base branch name (without `refs/heads/`), validated against git ref rules
 * in `baseBranchRefusal`. Kept as a plain string schema so JSON Schema contract
 * generation stays expressible.
 */
export const baseBranchSchema = z.string().trim().min(1).max(255);

/**
 * Shared `git check-ref-format --branch` syntax check used by both task branch
 * naming (`taskBranches.ts`) and custom base branch validation (`baseBranchRefusal`).
 * Returns a short reason phrase when git would reject `name`, or undefined when valid.
 */
export function gitBranchSyntaxRefusal(name: string): string | undefined {
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (!name) return "is empty";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name === "HEAD") return "is HEAD";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name === "@") return "is @";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name.startsWith("-")) return "starts with a hyphen";
  const hasControlOrSpace = [...name].some((ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x20 || code === 0x7f;
  });
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (hasControlOrSpace) return "has a space or a control character";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (/[~^:?*[\\]/.test(name)) return "has one of ~ ^ : ? * [ \\";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name.includes("..")) return "has two dots in a row";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name.includes("@{")) return "has @{";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//"))
    return "starts or ends with a slash, or has two in a row";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name.endsWith(".")) return "ends with a dot";
  // i18n-exempt: internal phrase composed into tool/git refusals
  if (name.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock")))
    return "has a part that starts with a dot or ends with .lock";
  return undefined;
}

/**
 * Why a custom base branch name is refused, or undefined when valid.
 * Enforces git check-ref-format rules and rejects `refs/` prefixes so the name
 * is always a plain branch name under `refs/heads/`.
 */
export function baseBranchRefusal(raw: string): string | undefined {
  const name = raw.trim();
  // i18n-exempt: tool/API refusal; Settings UI renders localized catalog text
  if (!name) return "Base branch name cannot be empty.";
  // i18n-exempt: tool/API refusal; Settings UI renders localized catalog text
  if (name.length > 255) return "Base branch name must be 255 characters or fewer.";
  // i18n-exempt: tool/API refusal; Settings UI renders localized catalog text
  if (name.startsWith("refs/"))
    return `Base branch "${name}" should be a branch name without "refs/".`;
  const syntax = gitBranchSyntaxRefusal(name);
  // i18n-exempt: tool/API refusal; Settings UI renders localized catalog text
  if (syntax) return `Base branch "${name}" ${syntax}; git takes no such branch name.`;
  return undefined;
}

/**
 * Whether a repository supports custom base branches: pull-request delivery on
 * a host with change requests (GitHub, GitLab, Bitbucket). Local-only, plain-Git,
 * and personal workspaces land on their existing local/default paths.
 */
export function supportsCustomBaseBranch(
  repo:
    | {
        kind?: RepoView["kind"] | null;
        delivery?: RepoView["delivery"] | null;
        origin?: string | null;
        host?: RepoView["host"];
      }
    | null
    | undefined,
): boolean {
  if (!repo || repo.kind === "personal" || !opensPullRequest(repo.delivery) || !repo.origin)
    return false;
  const hostKind = repo.host !== undefined ? repo.host?.kind : forgeOf(repo.origin).kind;
  return hasChangeRequests(hostKind);
}

// i18n-exempt: tool/API refusal served to the first mate or Settings error handler
export const CUSTOM_BASE_UNSUPPORTED_REFUSAL =
  "Custom base branch settings and overrides apply only to projects whose changes ship through pull requests on GitHub, GitLab or Bitbucket.";

export type BaseBranchTaskShape = {
  resolved_base?: { branch: string | null; sha: string } | null;
  branch_from?: string | null;
  start_at_approval?: string | null;
  built_on?: { task: string; branch: string; head: string } | null;
  use_default_base?: boolean | null;
  base_branch?: string | null;
  deliverable?: string | null;
  kind?: string | null;
  delivery_ask?: RepoDelivery;
  policies?: { delivery?: RepoDelivery | null };
};

export type BaseBranchTask = {
  branch?: string | null;
  worktreeDir?: string | null;
  startedAt?: number | null;
  kind?: string;
  shape?: BaseBranchTaskShape | null;
};

/**
 * Task-level custom base branch eligibility: requires a non-personal PR-delivery
 * repository on a change-request host AND an effective task delivery that ships
 * through pull requests (never local-only or projectless tasks).
 */
export function taskSupportsCustomBaseBranch(
  task: BaseBranchTask | null | undefined,
  repo:
    | {
        kind?: RepoView["kind"] | null;
        delivery?: RepoView["delivery"] | null;
        origin?: string | null;
        host?: RepoView["host"];
      }
    | null
    | undefined,
): boolean {
  if (!repo || repo.kind === "personal" || !repo.origin) return false;
  const effectiveDelivery = deliveryForRecord(
    { shape: task?.shape ?? undefined },
    repo.delivery ?? undefined,
  );
  if (!opensPullRequest(effectiveDelivery)) return false;
  const hostKind = repo.host !== undefined ? repo.host?.kind : forgeOf(repo.origin).kind;
  return hasChangeRequests(hostKind);
}

/**
 * The custom base branch for a task, or undefined when it uses the repository's
 * default branch:
 * 1. Once prepared (`resolved_base` stamped), that prepared destination is authoritative
 *    so later project setting edits never redirect already-prepared work.
 * 2. Task-to-task starts (`branch_from`, `start_at_approval`, `built_on`) never inherit
 *    the project's `workingBranch`.
 * 3. Explicit `use_default_base` overrides `workingBranch`.
 * 4. Explicit per-task `base_branch` wins over `repo.workingBranch`.
 * 5. Already-prepared/active tasks without `resolved_base` never retroactively inherit
 *    a newly edited `repo.workingBranch`.
 * 6. `repo.workingBranch` applies only when the task's effective delivery supports custom bases.
 */
export function effectiveBaseBranch(
  task?: BaseBranchTask | null,
  repo?: Partial<Pick<RepoView, "kind" | "delivery" | "origin" | "host" | "workingBranch">> | null,
): string | undefined {
  const shape = task?.shape;
  if (shape?.resolved_base !== undefined && shape.resolved_base !== null) {
    return shape.resolved_base.branch?.trim() || undefined;
  }
  if (shape?.branch_from || shape?.start_at_approval || shape?.built_on) return undefined;
  if (shape?.use_default_base) return undefined;
  const taskBranch = shape?.base_branch?.trim();
  if (taskBranch) return taskBranch;
  if (task?.branch || task?.worktreeDir || task?.startedAt) return undefined;
  if (task?.kind && task.kind !== "work") return undefined;
  if (shape?.deliverable && shape.deliverable !== "change") return undefined;
  if (shape?.kind && ["plan", "research", "retrieval", "reproduce", "review"].includes(shape.kind))
    return undefined;
  if (repo && taskSupportsCustomBaseBranch(task, repo)) {
    const repoBranch = repo.workingBranch?.trim();
    if (repoBranch) return repoBranch;
  }
  return undefined;
}

/**
 * Whether an unstarted change task in a project with `askBaseBranch` enabled
 * still lacks a recorded base branch choice (either an explicit `base_branch` or
 * an explicit `use_default_base: true`) and must wait before dispatch.
 */
export function needsBaseBranchAsk(
  task: BaseBranchTask | undefined,
  repo: Pick<RepoView, "kind" | "delivery" | "origin" | "host" | "askBaseBranch"> | undefined,
): boolean {
  if (!task || !repo || repo.askBaseBranch !== true || !taskSupportsCustomBaseBranch(task, repo))
    return false;
  if (task.kind && task.kind !== "work") return false;
  if (task.branch || task.worktreeDir || task.startedAt) return false;
  const shape = task.shape;
  if (shape?.deliverable && shape.deliverable !== "change") return false;
  if (shape?.kind && ["plan", "research", "retrieval", "reproduce", "review"].includes(shape.kind))
    return false;
  if (shape?.resolved_base) return false;
  if (shape?.base_branch?.trim()) return false;
  if (shape?.use_default_base) return false;
  if (shape?.branch_from || shape?.start_at_approval || shape?.built_on) return false;
  return true;
}
