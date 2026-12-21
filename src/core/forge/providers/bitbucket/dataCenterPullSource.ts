import type { ForgeChange } from "../../forge";
import { dataCenterFullName } from "./dataCenterContributions";
import type { DataCenterRepository } from "./dataCenterProjects";

export type RefJson = {
  id?: string;
  displayId?: string;
  latestCommit?: string;
  repository?: DataCenterRepository | null;
};

export function dataCenterPushSource(
  source?: DataCenterRepository | null,
): Pick<ForgeChange, "headPushRepo"> {
  if (typeof source?.project?.key !== "string" || typeof source.slug !== "string") return {};
  return { headPushRepo: dataCenterFullName(source.project.key, source.slug) };
}
