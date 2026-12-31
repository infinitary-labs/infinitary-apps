import type { TaskRecord } from "../storage/taskRecords";

/**
 * The project a task's merge happens in: a named review's own project, else
 * the selected target's project, else the task's own (INF-2510).
 */
export function mergeTargetRepoId(
  record: TaskRecord | undefined,
  reviewId?: string,
): string | undefined {
  if (!record) return undefined;
  if (reviewId) {
    const review = record.delivery?.mergeReviews?.find((item) => item.id === reviewId);
    return review?.repoId ?? record.repoId ?? undefined;
  }
  return record.delivery?.checkTarget?.repoId ?? record.repoId ?? undefined;
}
