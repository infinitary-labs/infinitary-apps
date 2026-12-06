import { z } from "zod";

/**
 * A custom base branch name (without `refs/heads/`), validated against git ref rules
 * in `baseBranchRefusal`. Kept as a plain string schema so JSON Schema contract
 * generation stays expressible.
 */
export const baseBranchSchema = z.string().trim().min(1).max(255);

/**
 * Why a custom base branch name is refused, or undefined when valid.
 * Enforces git check-ref-format rules and rejects `refs/` prefixes and leading dashes
 * so the name is always a plain branch name under `refs/heads/`.
 */
export function baseBranchRefusal(raw: string): string | undefined {
  const name = raw.trim();
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (!name) return "Base branch name cannot be empty.";
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (name.length > 255) return "Base branch name must be 255 characters or fewer.";
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (name.startsWith("-")) return `Base branch "${name}" cannot start with "-".`;
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (name.startsWith("refs/"))
    return `Base branch "${name}" should be a branch name without "refs/".`;
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//"))
    return `Base branch "${name}" has an invalid slash.`;
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (name.includes("..") || name.includes("@{") || name.endsWith("."))
    return `Base branch "${name}" is not a valid git branch name.`;
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (name === "@") return `Base branch "${name}" is not a valid git branch name.`;
  // Control chars, DEL, space, tilde, caret, colon, question, asterisk, open bracket, backslash.
  const hasForbiddenChar =
    /[ ~^:?*[\\]/.test(name) ||
    [...name].some((ch) => {
      const code = ch.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    });
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (hasForbiddenChar)
    return `Base branch "${name}" contains characters git does not allow in a branch name.`;
  const segments = name.split("/");
  // i18n-exempt: branch-name validation refusal served to tools and settings error handler
  if (segments.some((s) => !s || s.startsWith(".") || s.endsWith(".lock")))
    return `Base branch "${name}" is not a valid git branch name.`;
  return undefined;
}

/**
 * The custom base branch for a task, or undefined when it uses the repository's
 * default branch: a task's own `base_branch` wins over the repository's `workingBranch`.
 */
export function effectiveBaseBranch(
  task?: { shape?: { base_branch?: string | null } | null } | null,
  repo?: { workingBranch?: string | null } | null,
): string | undefined {
  const taskBranch = task?.shape?.base_branch?.trim();
  if (taskBranch) return taskBranch;
  const repoBranch = repo?.workingBranch?.trim();
  if (repoBranch) return repoBranch;
  return undefined;
}
