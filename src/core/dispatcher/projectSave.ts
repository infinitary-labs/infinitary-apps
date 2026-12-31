import type { RepoPolicyPatch, RepoView } from "@shared/repos";
import type { CoreServices } from "../coreServices";
import { configureWithAccount } from "../forge/projectAccountChoice";
import { saveWithBatchName } from "./batchNameSave";
import { saveFollowingFolder } from "./projectFolder";

type ProjectSaveServices = Pick<
  CoreServices,
  "repos" | "batchNames" | "tasks" | "supervisor" | "paths"
>;

export async function saveProjectSettings(
  services: ProjectSaveServices,
  repoId: string,
  changes: RepoPolicyPatch,
  before: RepoView | undefined,
): Promise<RepoView> {
  const configured = await saveWithBatchName(services, repoId, changes, (rest) =>
    saveFollowingFolder(services, repoId, rest, () =>
      configureWithAccount(services, before, repoId, rest),
    ),
  );
  if (configured.leaveMerges) services.supervisor.leaveMergesProject(configured);
  return configured;
}
