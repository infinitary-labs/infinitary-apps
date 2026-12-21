import { z } from "zod";
import { isForkReview, type MergeReview } from "./mergeReview";

/** A host-confirmed source from an explicit publication or a review that allows maintainer edits. */
export type OpenedPushHead = Pick<
  MergeReview,
  "kind" | "host" | "owner" | "name" | "number" | "branch"
> & {
  headRepo: string;
};

export function openedPushHeadOf(review: MergeReview): OpenedPushHead | undefined {
  const { kind, host, owner, name, number, branch, headRepo } = review;
  if (!review.opened || !headRepo) return undefined;
  return { kind, host, owner, name, number, branch, headRepo };
}

export type TaskChangeBranches = {
  /** Explicit publication outlives the bounded history of individual check readings. */
  openedPushHeads?: OpenedPushHead[];
  /** Reviews a merge card may name; only the check target selects one. */
  mergeReviews?: MergeReview[];
};

export function openedPushHeadsOf(delivery?: TaskChangeBranches | null): readonly OpenedPushHead[] {
  if (delivery?.openedPushHeads) return delivery.openedPushHeads;
  const heads: OpenedPushHead[] = [];
  for (const review of delivery?.mergeReviews ?? []) {
    const head = openedPushHeadOf(review);
    if (head && !heads.some((item) => samePushRequest(item, head))) heads.push(head);
  }
  return heads;
}

export function editableReviewHeadsOf(reviews: readonly MergeReview[]): OpenedPushHead[] {
  const checked: MergeReview[] = [];
  const heads: OpenedPushHead[] = [];
  for (const review of reviews) {
    if (
      review.maintainerEditsAllowed === undefined ||
      checked.some((r) => samePushRequest(r, review))
    )
      continue;
    checked.push(review);
    const { kind, host, owner, name, number, branch, headRepo } = review;
    if (review.maintainerEditsAllowed && headRepo && isForkReview(review))
      heads.push({ kind, host, owner, name, number, branch, headRepo });
  }
  return heads;
}

type PushRequest = Pick<OpenedPushHead, "kind" | "host" | "owner" | "name" | "number">;

export function samePushRequest(a: PushRequest, b: PushRequest): boolean {
  return (
    a.kind === b.kind &&
    a.host === b.host &&
    a.owner === b.owner &&
    a.name === b.name &&
    a.number === b.number
  );
}

export const gitPushRepositorySchema = z.strictObject({
  host: z.string().min(1).max(255),
  repository: z.string().min(1).max(4096),
});

export type GitPushRepository = z.infer<typeof gitPushRepositorySchema>;

export const taskPushBranchesSchema = z.strictObject({
  owned: z.array(z.string()),
  working: z.array(z.string()),
});

export type TaskPushBranches = z.infer<typeof taskPushBranchesSchema>;

export type ReadTaskPushBranches = (
  taskId: string,
  destination: GitPushRepository,
) => TaskPushBranches | Promise<TaskPushBranches>;
