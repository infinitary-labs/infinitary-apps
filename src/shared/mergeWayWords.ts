import type { MergeWay } from "./batches";
import * as m from "./i18n/messages.generated";

/** A project's Merge method as Settings and the change card word it. */
export function mergeWayLabel(way: MergeWay | null | undefined): string {
  if (way === "squash") return m.settingsProjectsMergeWaySquash();
  if (way === "rebase") return m.settingsProjectsMergeWayRebase();
  if (way === "merge") return m.settingsProjectsMergeWayCommit();
  return m.settingsProjectsMergeWayDefault();
}
