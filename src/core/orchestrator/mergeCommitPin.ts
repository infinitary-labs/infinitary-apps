import type { MergeCommitPin, MergeReview } from "@shared/mergeReview";
import type { TaskDelivery } from "../storage/taskRecords";

type PullIdentity = Pick<MergeReview, "host" | "owner" | "name" | "number">;

export function samePinPull(a: PullIdentity, b: PullIdentity): boolean {
  return (
    a.number === b.number &&
    a.host.toLowerCase() === b.host.toLowerCase() &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.name.toLowerCase() === b.name.toLowerCase()
  );
}

export function mergeCommitPin(
  delivery: TaskDelivery | null | undefined,
  pull: PullIdentity,
): MergeCommitPin | undefined {
  return (
    delivery?.mergeCommitPins?.find((pin) => samePinPull(pin, pull)) ??
    delivery?.mergeReviews?.find((review) => review.mergeCommit && samePinPull(review, pull))
  );
}

export function reviewRespectsPin(
  delivery: TaskDelivery | null | undefined,
  review: MergeReview,
): boolean {
  const pin = mergeCommitPin(delivery, review);
  return (
    !pin ||
    Boolean(
      review.mergeCommit &&
        !review.skips &&
        review.headSha === pin.headSha &&
        review.branch === pin.branch &&
        review.base === pin.base &&
        review.headRepoId === pin.headRepoId,
    )
  );
}
