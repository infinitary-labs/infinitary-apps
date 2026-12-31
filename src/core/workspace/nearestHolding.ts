import { sameOrInside } from "./repoFolders";

/**
 * The repository whose own folder holds `path` strictly inside it, the
 * deepest when several do, read by real paths. A repository at `path` itself
 * is not one that holds it.
 */
export function nearestHolding<Repo extends { path: string }>(
  repos: readonly Repo[],
  path: string,
  realPath: (path: string) => string,
): Repo | undefined {
  const real = realPath(path);
  let nearest: { repo: Repo; held: string } | undefined;
  for (const repo of repos) {
    const held = realPath(repo.path);
    if (
      held !== real &&
      sameOrInside(real, held) &&
      (!nearest || held.length > nearest.held.length)
    )
      nearest = { repo, held };
  }
  return nearest?.repo;
}
