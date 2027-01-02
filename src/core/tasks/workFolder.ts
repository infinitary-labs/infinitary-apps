import { isFolderRepair } from "@shared/routingPolicy";
import type { TaskRecord } from "../storage/taskRecords";

/**
 * Where a task that runs at the home works: its working copy, or with none,
 * as in the personal workspace, the repository itself. A folder repair that
 * started above its missing folder works there, even once the folder is back
 * (INF-572). Empty while the record names no folder yet.
 */
export function workFolderOf(
  record: Pick<TaskRecord, "shape" | "worktreeDir" | "repoDir">,
): string {
  const inPlace = record.shape?.in_place;
  const startedIn = isFolderRepair(inPlace) ? inPlace.started_in : undefined;
  return startedIn || record.worktreeDir || record.repoDir;
}
