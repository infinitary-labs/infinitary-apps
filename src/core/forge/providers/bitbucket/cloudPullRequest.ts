import type { ForgeChange } from "../../forge";
import type { CloudParticipantJson } from "./reviews";

type Endpoint = {
  branch?: { name?: string };
  commit?: { hash?: string } | null;
  repository?: { full_name?: string; uuid?: string } | null;
};

export type PullRequestJson = {
  id: number;
  title?: string;
  description?: string | null;
  summary?: { raw?: string | null } | null;
  /** `OPEN`, `MERGED`, `DECLINED` or `SUPERSEDED`. */
  state?: string;
  draft?: boolean;
  queued?: boolean;
  source?: Endpoint;
  destination?: Endpoint;
  merge_commit?: { hash?: string } | null;
  links?: { html?: { href?: string } };
  participants?: CloudParticipantJson[];
  author?: { nickname?: string; username?: string } | null;
};

export function cloudPushSource(request: PullRequestJson): Pick<ForgeChange, "headRepo"> {
  const headRepo = request.source?.repository?.full_name;
  return headRepo ? { headRepo } : {};
}
