import type { ForgeChange, ForgeLocation } from "../../forge";

export type MergeRequestJson = {
  updated_at?: string;
  iid: number;
  project_id?: number;
  source_project_id?: number;
  /** The project the merge request merges into; a fork's source differs from it. */
  target_project_id?: number;
  source_branch: string;
  target_branch: string;
  title: string;
  description?: string | null;
  web_url: string;
  /** `opened`, `closed`, `locked` (GitLab is merging it) or `merged`. */
  state: string;
  sha?: string | null;
  /**
   * The merge request's newest diff version: its head, and `start_sha`, the
   * target branch's head when GitLab made that version.
   */
  diff_refs?: { head_sha?: string | null; start_sha?: string | null } | null;
  draft?: boolean;
  work_in_progress?: boolean;
  detailed_merge_status?: string;
  merge_status?: string;
  has_conflicts?: boolean;
  merge_commit_sha?: string | null;
  squash_commit_sha?: string | null;
  /** The merge request's own squash choice, which the project's squash setting may override. */
  squash?: boolean;
  /** Whether GitLab squashes it on merge, the project's squash setting taken into account. */
  squash_on_merge?: boolean;
  merge_error?: string | null;
  /** The people asked to review it. */
  reviewers?: { username?: string }[];
  author?: { username?: string } | null;
};

/**
 * Whether GitLab says a merge request's branch is in the project it merges
 * into, the one this forge read it from: a fork's source project differs,
 * and a merge request missing either id is not proven the project's.
 */
export function sameProject(request: MergeRequestJson): boolean {
  return (
    request.source_project_id !== undefined &&
    request.source_project_id === request.target_project_id
  );
}

export function gitLabPushSource(
  request: MergeRequestJson,
  location: ForgeLocation,
): Pick<ForgeChange, "headPushRepo"> {
  const { owner, name, source } = location;
  if (sameProject(request)) return { headPushRepo: `${owner}/${name}` };
  if (source && source.id === request.source_project_id) return { headPushRepo: source.fullName };
  return {};
}
