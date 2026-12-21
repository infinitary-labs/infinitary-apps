import type { ForgeChange } from "../../forge";
import { dataCenterFullName } from "./dataCenterContributions";
import type { DataCenterRepository } from "./dataCenterProjects";
import type { DataCenterReviewerJson } from "./reviews";

export type RefJson = {
  id?: string;
  displayId?: string;
  latestCommit?: string;
  repository?: DataCenterRepository | null;
};

export type PullRequestJson = {
  id: number;
  version?: number;
  title?: string;
  description?: string | null;
  /** `OPEN`, `MERGED` or `DECLINED`. */
  state?: string;
  draft?: boolean;
  fromRef?: RefJson;
  toRef?: RefJson;
  reviewers?: DataCenterReviewerJson[];
  author?: { user?: { name?: unknown; slug?: unknown } | null } | null;
  links?: { self?: { href?: unknown }[] };
  properties?: { mergeCommit?: { id?: unknown } | null } | null;
};

export function dataCenterPushSource(request: PullRequestJson): Pick<ForgeChange, "headPushRepo"> {
  const source = request.fromRef?.repository;
  if (typeof source?.project?.key !== "string" || typeof source.slug !== "string") return {};
  return { headPushRepo: dataCenterFullName(source.project.key, source.slug) };
}
