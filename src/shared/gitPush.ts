import { z } from "zod";
import type { MergeReview } from "./mergeReview";

/** A host-confirmed source bound to this task by explicit publication, not by reading checks. */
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

type PushHeadRecords = {
  openedPushHeads?: readonly OpenedPushHead[];
  mergeReviews?: readonly MergeReview[];
};

export function openedPushHeadsOf(delivery?: PushHeadRecords | null): readonly OpenedPushHead[] {
  if (delivery?.openedPushHeads) return delivery.openedPushHeads;
  const heads: OpenedPushHead[] = [];
  for (const review of delivery?.mergeReviews ?? []) {
    const head = openedPushHeadOf(review);
    if (head && !heads.some((item) => samePushRequest(item, head))) heads.push(head);
  }
  return heads;
}

export function samePushRequest(a: OpenedPushHead, b: OpenedPushHead): boolean {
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
