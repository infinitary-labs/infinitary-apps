import {
  LEAVE_MERGES_BATCH_REFUSAL,
  leavesMerges,
  type RepoPolicyPatch,
  type RepoView,
} from "@shared/repos";
import type { AppDatabase } from "../storage/db";

export function leaveMergesBatchRefusal(
  repo: RepoView,
  changes: RepoPolicyPatch,
): string | undefined {
  if (
    (changes.leaveMerges ?? leavesMerges(repo)) &&
    (changes.delivery ?? repo.delivery) === "queue-pr"
  )
    return LEAVE_MERGES_BATCH_REFUSAL;
  return undefined;
}

export function writeLeaveMerges(db: AppDatabase, id: string, changes: RepoPolicyPatch): void {
  if (changes.leaveMerges === undefined) return;
  db
    // i18n-exempt: SQL, never shown
    .prepare("UPDATE repos SET leave_merges = ? WHERE id = ?")
    .run(changes.leaveMerges ? 1 : 0, id);
}
