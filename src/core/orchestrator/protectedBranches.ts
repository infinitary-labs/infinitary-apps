import { forgeOf, isRepository } from "@shared/forge";
import type { ForgeWriteAsk } from "@shared/writeAsk";
import { type ApiProject, type ApiRoute, apiDialectAt, type ForgeApi } from "../forge/api";
import { guardApiWrite } from "../forge/apiWriteGuard";
import { type Forge, ForgeError } from "../forge/forge";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { GITHUB_HOST } from "./githubAskAccount";

type NamedRepo = {
  id?: string;
  origin?: string | null;
  workingBranch?: string | null;
  /** The registry's host, already resolved with the known hosts. */
  host?: { kind: string } | null;
};

/** An open task as the guard reads it: its project and the branch its work goes into. */
type IntoTask = { repoId: string | null; shape?: { into?: string } | null };

/**
 * Working branches of registered projects the route names, and the branches
 * their open tasks go into (docs/forge.md, "A task's own branch"), protected
 * as the default branch is.
 */
export function routeWorkingBranches(
  repos: { list(): readonly NamedRepo[] },
  path: string,
  tasks?: { listLive(): readonly IntoTask[] },
): () => Promise<readonly string[]> {
  return async () => {
    const named = repositoryInPath(path);
    const live = tasks?.listLive() ?? [];
    const names = repos.list().flatMap((repo) => {
      const into = live
        .filter((task) => repo.id !== undefined && task.repoId === repo.id)
        .map((task) => task.shape?.into?.trim())
        .filter((name): name is string => !!name);
      const branches = [repo.workingBranch?.trim(), ...into].filter(
        (name): name is string => !!name,
      );
      if (branches.length === 0) return [];
      const parsed = forgeOf(repo.origin);
      if (named) {
        if (!parsed.name || parsed.name.toLowerCase() !== named.name.toLowerCase()) return [];
        const owner = parsed.owner?.toLowerCase() ?? "";
        const askedOwner = named.owner.toLowerCase();
        const same = owner === askedOwner || owner.endsWith(`/${askedOwner}`);
        return same ? branches : [];
      }
      // A GitLab route can use the project ID. That ID is not the
      // origin path, and this guard does not read the project, so every
      // registered GitLab working branch is protected on that write. The kind
      // comes from the saved host: forgeOf without the known hosts reads
      // GitLab on a company's own server as plain Git.
      return gitlabProjectNumber(path) && repo.host?.kind === "gitlab" ? branches : [];
    });
    return [...new Set(names)];
  };
}

/** GitLab's `/projects/123/...`, not Bitbucket Data Center's `/projects/{key}/repos/{slug}`. */
function gitlabProjectNumber(path: string): boolean {
  const parts = path.split("?")[0]?.split("/").filter(Boolean).map(decodePart) ?? [];
  const at = parts.findIndex((part) => part.toLowerCase() === "projects");
  const id = at >= 0 ? parts[at + 1] : undefined;
  return Boolean(id && /^\d+$/.test(id) && parts[at + 2]?.toLowerCase() !== "repos");
}

/** The repository a gateway path names by its words, on any host; a numeric id names none. */
export function repositoryInPath(path: string): { owner: string; name: string } | undefined {
  const parts = path.split("?")[0]?.split("/").filter(Boolean).map(decodePart) ?? [];
  const lead = parts[0]?.toLowerCase();
  if ((lead === "repos" || lead === "repositories") && parts[1] && parts[2])
    return { owner: parts[1], name: parts[2] };
  if (lead === "projects" && parts[1]?.includes("/")) {
    const slash = parts[1].lastIndexOf("/");
    return { owner: parts[1].slice(0, slash), name: parts[1].slice(slash + 1) };
  }
  const projectsAt = parts.findIndex((part) => part.toLowerCase() === "projects");
  const reposAt = parts.findIndex((part) => part.toLowerCase() === "repos");
  if (projectsAt >= 0 && reposAt === projectsAt + 2 && parts[reposAt + 1])
    return { owner: parts[projectsAt + 1] ?? "", name: parts[reposAt + 1] ?? "" };
  return undefined;
}

function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The merge and protected-branch limits, for every path that sends a write.
 * A repository named by its id is guarded whichever project it is, since its
 * id does not say; its default and working branches are read from the
 * repository itself, only when the write names a branch, and an unreadable
 * one refuses.
 */
export async function guardProtected(
  {
    forge,
    api,
    via,
    forgeAt,
  }: {
    forge: Forge;
    api: ForgeApi;
    via: ForgeWriteAsk["via"];
    forgeAt?: (repository: ApiProject) => Forge;
  },
  route: ApiRoute,
  body: unknown,
  { repos, tasks }: { repos: RepoRegistry; tasks: TaskService },
  taskId?: string,
): Promise<void> {
  const kind = apiDialectAt(forge.kind, forge.host);
  const { repositoryId } = route;
  if (!kind || !(route.own || via === "account" || repositoryId !== undefined)) return;
  const repoId = taskId ? tasks.get(taskId)?.repoId : undefined;
  const origin = repoId ? repos.get(repoId)?.origin : undefined;
  // A task's own empty project keeps the refusal, however the write names it: a write there can go
  // with no yes, and a commit made on the host shares no history with its clone's (docs/fleet.md).
  const own = (named: { owner: string; name: string } | undefined) =>
    route.own ||
    (!!named &&
      isRepository(origin ?? undefined, forge.host ?? GITHUB_HOST, `${named.owner}/${named.name}`));
  if (repositoryId === undefined) {
    const working = routeWorkingBranches(repos, route.path, tasks);
    const named = repositoryInPath(route.path);
    const written = (named && forgeAt?.(named)) || forge;
    return guardApiWrite(
      kind,
      route,
      body,
      () => written.defaultBranch(),
      working,
      own(named) ? undefined : api.holdsNoCommit,
    );
  }
  let read: ReturnType<NonNullable<ForgeApi["repositoryById"]>> | undefined;
  const named = () => {
    if (!api.repositoryById)
      throw new ForgeError("unsupported", "This host names no repository by id.");
    read ??= api.repositoryById(repositoryId);
    return read;
  };
  await guardApiWrite(
    kind,
    route,
    body,
    async () => {
      const { defaultBranch } = await named();
      if (!defaultBranch) throw new ForgeError("not-found", `${api.place} named no default branch`);
      return defaultBranch;
    },
    async () => {
      const { owner, name } = await named();
      // Encoded, since a GitLab project's groups hold slashes of their own.
      const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
      return routeWorkingBranches(repos, path, tasks)();
    },
    async (asked) => !own(await named()) && (await api.holdsNoCommit?.(asked)) === true,
  );
}
