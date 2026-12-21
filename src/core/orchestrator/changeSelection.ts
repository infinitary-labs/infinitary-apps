import { openedPushHeadOf, openedPushHeadsOf, samePushRequest } from "@shared/gitPush";
import { MERGE_REVIEW_CAP, type MergeReview } from "@shared/mergeReview";
import { isForkReview } from "../forge";
import { openedByTask } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";

export type ChangeSelectionOptions = { url?: string | null; pushRepository?: string };

export function selectionRecords(
  record: TaskRecord,
  review: MergeReview,
  options: ChangeSelectionOptions,
) {
  const named =
    review.opened || !openedByTask(record, review.number, review.repoId ?? record.repoId)
      ? review
      : { ...review, opened: true as const };
  const kept = [
    named,
    ...(record.delivery?.mergeReviews ?? []).filter(({ id }) => id !== review.id),
  ].slice(0, MERGE_REVIEW_CAP);
  const own = review.branch === record.branch && !isForkReview(review);
  return {
    own,
    permissions: {
      mergeReviews: kept,
      ...(own ? {} : { checkTarget: named }),
      ...pushHeadRecords(record, review, options),
    },
  };
}

function pushHeadRecords(
  record: TaskRecord,
  review: MergeReview,
  { pushRepository }: ChangeSelectionOptions,
) {
  const pushHead = pushRepository
    ? openedPushHeadOf({ ...review, headRepo: pushRepository })
    : undefined;
  if (!pushHead && record.delivery?.openedPushHeads) return {};
  // Freeze legacy authority before replacing reviews. A later check can carry `opened` for display only.
  const kept = openedPushHeadsOf(record.delivery);
  return {
    openedPushHeads: pushHead
      ? [...kept.filter((item) => !samePushRequest(item, pushHead)), pushHead]
      : [...kept],
  };
}
