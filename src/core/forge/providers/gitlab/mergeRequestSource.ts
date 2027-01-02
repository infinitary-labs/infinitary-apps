import type { ForgeChange, ForgeLocation } from "../../forge";

type ProjectIds = { source_project_id?: number; target_project_id?: number };

/**
 * Whether GitLab says a merge request's branch is in the project it merges
 * into, the one this forge read it from: a fork's source project differs,
 * and a merge request missing either id is not proven the project's.
 */
export function sameProject(request: ProjectIds): boolean {
  return (
    request.source_project_id !== undefined &&
    request.source_project_id === request.target_project_id
  );
}

export function gitLabPushSource(
  request: ProjectIds,
  location: ForgeLocation,
): Pick<ForgeChange, "headPushRepo"> {
  const { owner, name, source } = location;
  if (sameProject(request)) return { headPushRepo: `${owner}/${name}` };
  if (source && source.id === request.source_project_id) return { headPushRepo: source.fullName };
  return {};
}
