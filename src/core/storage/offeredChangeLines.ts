import type { TaskDelivery } from "./taskRecords";

/** Counts saved before targets were tracked stay visible until the next reading. */
export function offeredChangeLines(
  delivery: TaskDelivery | null | undefined,
  head = delivery?.headSha,
): TaskDelivery["changeLines"] {
  const lines = delivery?.changeLines;
  return lines &&
    (head === undefined || lines.head === head) &&
    (lines.targetBranch === undefined || lines.targetBranch === delivery?.prBase)
    ? lines
    : undefined;
}

/** Only a reading with the exact target can spare a refresh, even at the same head. */
export function measuredChangeLines(
  delivery: TaskDelivery | null | undefined,
  head?: string,
): TaskDelivery["changeLines"] {
  const lines = offeredChangeLines(delivery, head);
  return lines?.targetBranch === delivery?.prBase ? lines : undefined;
}
