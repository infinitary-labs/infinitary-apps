import { z } from "zod";

const pullNumber = z.number().int().min(1).max(2_147_483_647);
export const threadNodeId = z.string().min(1).max(512).regex(/^\S+$/);
const cursor = z.string().min(1).max(2048);

export const listReviewThreadsInput = z.object({
  pullNumber,
  after: cursor.optional(),
});
export const setReviewThreadInput = z.object({
  pullNumber,
  threadId: threadNodeId,
  resolution: z.enum(["resolve", "unresolve"]),
});

export type ListReviewThreadsInput = z.infer<typeof listReviewThreadsInput>;
export type SetReviewThreadInput = z.infer<typeof setReviewThreadInput>;

export type ReviewThreadPage = {
  threads: {
    id: string;
    isResolved: boolean;
    viewerCanResolve: boolean;
    viewerCanUnresolve: boolean;
    commentUrl: string | null;
  }[];
  nextCursor?: string;
};

export type ReviewThreadResult = { id: string; isResolved: boolean; changed: boolean };
