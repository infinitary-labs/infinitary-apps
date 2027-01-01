import type { RepoPolicyPatch, RepoView } from "@shared/repos";
import type { CoreServices } from "../coreServices";

type CardServices = Pick<CoreServices, "repos" | "projectFiles" | "supervisor">;

/** An open merge card says how its merge is written (`mergeReplaysWords`). */
export function redrawMergeWay(services: CardServices, changes: RepoPolicyPatch): void {
  if (changes.localMergeWay !== undefined) services.supervisor.cards.refreshSettleFacts();
}

export async function applyFileSettings(
  services: CardServices,
  repoId: string,
  commit: string,
): Promise<RepoView> {
  await services.projectFiles.applySettings(repoId, commit);
  services.supervisor.cards.refreshSettleFacts();
  const repo = services.repos.get(repoId);
  if (!repo) throw new Error(`Unknown repo_id "${repoId}".`);
  return repo;
}
