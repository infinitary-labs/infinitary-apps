import { allowanceResetOf, isSignInForgeFailure, isTransientForgeFailure } from "../../forge";

/**
 * What the active rule sets on a branch ask of a pull request's checks
 * (`GET /rules/branches/{branch}`, readable with read access): each status
 * check context a `required_status_checks` rule names, and each tool a
 * `code_scanning` rule waits on. A branch protection rule is no rule set, so
 * its required checks are not here. `unread` marks a list GitHub refused, does
 * not know or cut short, which reads as no rules. `unnamedHolds` marks a rule
 * that can hold a pull request on checks it does not name, such as one that
 * requires workflows, deployments or code quality results to pass.
 */
export type BranchCheckRules = {
  required: string[];
  codeScanning: string[];
  unread?: true;
  unnamedHolds?: true;
};

/**
 * Rule types that hold no check or name each one they hold. Any other type,
 * such as `workflows`, `required_deployments` or `code_quality`, or one GitHub
 * adds later, can hold a pull request on a check the list does not name.
 */
const NAMES_ITS_CHECKS = new Set([
  "required_status_checks",
  "code_scanning",
  "creation",
  "update",
  "deletion",
  "non_fast_forward",
  "required_linear_history",
  "required_signatures",
  "pull_request",
  "merge_queue",
  "copilot_code_review",
  "commit_message_pattern",
  "commit_author_email_pattern",
  "committer_email_pattern",
  "branch_name_pattern",
  "tag_name_pattern",
  "file_path_restriction",
  "max_file_path_length",
  "file_extension_restriction",
  "max_file_size",
]);

type RuleJson = {
  type?: string;
  parameters?: {
    required_status_checks?: { context?: unknown }[];
    code_scanning_tools?: { tool?: unknown }[];
  };
};

const NONE: BranchCheckRules = { required: [], codeScanning: [], unread: true };

/**
 * `pages` is the forge's own paged GET. A list GitHub refuses, does not
 * know (an older Enterprise Server) or cuts short says nothing, so it reads
 * as no rules; a passing hiccup, a rate limit refusal or a refused sign-in
 * fails the caller's reading instead, as its other reads do.
 */
export async function readBranchCheckRules(
  repoPath: string,
  branch: string,
  pages: <T>(
    path: string,
    itemsOf: (page: unknown) => T[],
  ) => Promise<{ items: T[]; complete: boolean }>,
): Promise<BranchCheckRules> {
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  let listed: { items: RuleJson[]; complete: boolean };
  try {
    listed = await pages<RuleJson>(`${repoPath}/rules/branches/${encoded}`, (page) =>
      Array.isArray(page) ? (page as RuleJson[]) : [],
    );
  } catch (caught) {
    if (
      isSignInForgeFailure(caught) ||
      isTransientForgeFailure(caught) ||
      allowanceResetOf(caught) !== undefined
    )
      throw caught;
    return NONE;
  }
  if (!listed.complete) return NONE;
  const required = new Set<string>();
  const codeScanning = new Set<string>();
  let unnamedHolds = false;
  for (const rule of listed.items) {
    if (!NAMES_ITS_CHECKS.has(rule.type ?? "")) unnamedHolds = true;
    if (rule.type === "required_status_checks")
      for (const check of rule.parameters?.required_status_checks ?? [])
        if (typeof check.context === "string" && check.context) required.add(check.context);
    if (rule.type === "code_scanning")
      for (const tool of rule.parameters?.code_scanning_tools ?? [])
        if (typeof tool.tool === "string" && tool.tool) codeScanning.add(tool.tool);
  }
  return {
    required: [...required],
    codeScanning: [...codeScanning],
    ...(unnamedHolds ? { unnamedHolds: true as const } : {}),
  };
}
