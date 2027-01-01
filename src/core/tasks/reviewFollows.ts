import { isReviewAdvice } from "@shared/reviewAdvice";
import { CLOUD } from "@shared/runsIn";
import type { TaskRecord } from "../storage/taskRecordTypes";
import { readsBuilder } from "./readsBuilder";
import type { TaskService } from "./taskService";

export type ReviewTasks = Pick<TaskService, "get" | "lastReportEntries"> & {
  graph: { openChildren(taskId: string): TaskRecord[] };
};

/** The task's own open independent reviews. */
export function openReviewsOf(
  tasks: { graph: { openChildren(taskId: string): TaskRecord[] } },
  taskId: string,
): TaskRecord[] {
  return tasks.graph.openChildren(taskId).filter((child) => child.shape?.kind === "review");
}

/**
 * Whether an open review goes along when its builder moves to another
 * computer, rather than holding the move (docs/helper/review-goes-along.md;
 * the captain: "Carry the review across"): an independent
 * review that passed the code at the version it was assigned and waits for
 * the builder's live validation, with no question to the first mate left
 * and no advice on its findings open. A turn of it under way still holds
 * the move until it ends (`ComputerMoveEligibility.reviewWaits`).
 */
export function reviewFollows(
  tasks: Pick<ReviewTasks, "lastReportEntries" | "graph">,
  builder: Pick<TaskRecord, "delivery"> | undefined,
  review: TaskRecord,
): boolean {
  if (!readsBuilder(review)) return false;
  const assigned = review.delivery?.headSha;
  if (!assigned || review.delivery?.passedHead !== assigned) return false;
  if (
    builder?.delivery?.reviewVerdict !== "findings" &&
    tasks.lastReportEntries(review.id).at(-1)?.declared.needsFirstmate
  )
    return false;
  return !tasks.graph.openChildren(review.id).some((child) => isReviewAdvice(child.shape));
}

/**
 * Whether the task's move, asked now or waiting, waits for an open review of
 * it: one that does not go along (`reviewFollows`), one still on a move of
 * its own (`ownMoveStands`, so the two never part), or any while the move
 * was read to leave its reviews behind (`ComputerMove.reviewStays`) or
 * leaves a cloud sandbox, where its review stays with it. The move's safe
 * pause and the heavy-run lines' moving list both read this, so a move
 * never waits for its review while its waiting runs leave the line, and
 * never leaves them in while it no longer waits for it.
 */
export function reviewHoldsMove(tasks: ReviewTasks, taskId: string): boolean {
  const reviews = openReviewsOf(tasks, taskId);
  if (!reviews.length) return false;
  const record = tasks.get(taskId);
  const move = record?.shape?.computer_move;
  const fromCloud = move ? move.from === CLOUD : record?.runsIn === CLOUD && !record.deviceId;
  if (move?.reviewStays || fromCloud || reviews.some(ownMoveStands)) return true;
  return reviews.some((review) => !reviewFollows(tasks, record, review));
}

/**
 * Whether the task is a review on its way to where its builder went
 * (`ComputerMove.follows`), its move not yet ended: the one reading of a
 * review that went along, for its lane, its move's end and its next turn.
 */
export function followsBuilder(record: Pick<TaskRecord, "shape"> | undefined): boolean {
  return record?.shape?.computer_move?.follows !== undefined;
}

/**
 * Whether a review still has a move of its own standing: one to where its
 * builder went (`followsBuilder`), or one the first mate's move home handed
 * over, still reopening or removing its old copy. Its builder's next move
 * waits for it, so no second move replaces what that one still owes.
 */
export function ownMoveStands(record: Pick<TaskRecord, "shape"> | undefined): boolean {
  return record?.shape?.computer_move !== undefined;
}
