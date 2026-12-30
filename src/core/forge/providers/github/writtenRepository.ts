import type { ApiProject, ApiRoute, ForgeApiResponse } from "../../api";
import { ForgeError } from "../../forge";

/** What the gateway reads about the repository a write names, before it sends the write. */

export async function repositoryById(
  get: (path: string) => Promise<unknown>,
  id: string,
): Promise<ApiProject & { defaultBranch: string }> {
  const repo = (await get(`/repositories/${encodeURIComponent(id)}`)) as {
    full_name?: string;
    default_branch?: string;
  };
  const [owner, name] = repo.full_name?.split("/") ?? [];
  if (!owner || !name || !repo.default_branch)
    throw new ForgeError("not-found", "GitHub named no repository or no default branch");
  return { owner, name, defaultBranch: repo.default_branch };
}

export async function holdsNoCommit(
  get: (path: string) => Promise<ForgeApiResponse>,
  { path, repositoryId }: ApiRoute,
): Promise<boolean> {
  // `/repositories/{id}` or `/repos/{owner}/{repo}`, after the leading slash.
  const repository = (path.split("?")[0] ?? "")
    .split("/")
    .slice(0, repositoryId === undefined ? 4 : 3)
    .join("/");
  // GitHub answers 409 "Git Repository is empty." for the commits of one with none.
  return (await get(`${repository}/commits?per_page=1`)).status === 409;
}
