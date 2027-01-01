import { said, saidMark } from "@shared/i18n/said";
import type { RepoDelivery, RepoView } from "@shared/repos";
import { conflictHolds } from "../workspace/localLand";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

/** What a project's local merge way adds to its merge cards. */

export function localConflictFills(conflict: { into: string; files: string[] }) {
  return { branch: conflict.into, files: conflict.files.join(", ") };
}

export function localClashHolds(
  options: Pick<CrewSupervisorOptions, "tasks" | "repos">,
  taskId: string,
): boolean {
  const record = options.tasks.get(taskId);
  const clash = record?.delivery?.localConflict;
  if (!clash) return false;
  return conflictHolds(clash, options.repos.get(record.repoId ?? "")?.localMergeWay);
}

/**
 * Said before the click: a replay writes no commit that could carry the change's words.
 * Never a `div`: the fact strip ends at the first `</div>` (`splitSettleFacts`).
 */
export function mergeReplayLine(
  part: "whole" | (string & {}),
  delivery: RepoDelivery | undefined,
  repo: RepoView | undefined,
): string {
  return part === "whole" && delivery === "local-only" && repo?.localMergeWay === "rebase"
    ? `<p class="inf-foot-files" data-local-merge-way>${saidMark(said("mergeReplaysWords"))}</p>`
    : "";
}
