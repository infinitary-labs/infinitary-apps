import type { InboxRow, InboxStore } from "../storage/inboxStore";
import type { TaskService } from "../tasks/taskService";
import type { WakeEnvelope } from "./wakes";

/**
 * Clears the copies of a task's policy notice that earlier versions queued at
 * every start (#2559). An idle task takes no turn for a notice alone, so
 * copies that fill the rows one delivery reads (`INBOX_PENDING_LIMIT`) keep
 * every later message from it.
 */

/** The notices kept so far, by content, reading a lane newest first. */
export type NoticeSweep = ReadonlySet<string>;

export const sweepStart: NoticeSweep = new Set();

/**
 * Read the lane's next row: a notice's content, or null for a row the sweep
 * never touches. A notice goes when a newer one with its content was kept.
 */
export function sweepRow(
  kept: NoticeSweep,
  notice: string | null,
): { withdraw: boolean; next: NoticeSweep } {
  if (notice === null) return { withdraw: false, next: kept };
  if (kept.has(notice)) return { withdraw: true, next: kept };
  return { withdraw: false, next: new Set(kept).add(notice) };
}

/** Every delivery mark a row carries, as a row no turn has tried has it. */
const UNTRIED = {
  deliveredAt: null,
  attempts: 0,
  lastAttemptAt: null,
  escalatedAt: null,
  failures: 0,
  failingSince: null,
  nextAttemptAt: null,
  cuts: 0,
  refusals: 0,
  stuckAt: null,
  crashes: 0,
  stuckCrashes: null,
} satisfies Omit<InboxRow, keyof WakeEnvelope | "id" | "recipient" | "createdAt">;

/**
 * The content of a policy notice no turn has tried, or null for any other
 * row. A notice carrying any mark can be what holds its lane or counts its
 * refusals, so the sweep leaves it.
 */
export function untriedNotice(row: InboxRow): string | null {
  if (row.facts?.kind !== "task-policies-changed") return null;
  const marks = Object.entries(UNTRIED) as [keyof typeof UNTRIED, number | null][];
  return marks.every(([mark, start]) => row[mark] === start) ? JSON.stringify(row.facts) : null;
}

/** The ids of a lane's repeated notices, its rows given oldest first. */
export function repeatedNotices(lane: readonly InboxRow[]): number[] {
  let kept = sweepStart;
  const repeats: number[] = [];
  for (const row of lane.toReversed()) {
    const { withdraw, next } = sweepRow(kept, untriedNotice(row));
    if (withdraw) repeats.push(row.id);
    kept = next;
  }
  return repeats;
}

/**
 * Clears every live task's repeated notices. Call it after the start's own
 * recovery, which queues a notice again when a quit came between it and its
 * once-name.
 */
export function clearRepeatedNotices(
  inbox: Pick<InboxStore, "allFor" | "withdraw">,
  tasks: Pick<TaskService, "listLive">,
): void {
  for (const record of tasks.listLive())
    if (record.shape?.policies?.revision) inbox.withdraw(repeatedNotices(inbox.allFor(record.id)));
}
