import type { InboxRow } from "../storage/inboxStore";
import type { WakeEnvelope } from "./wakes";

/**
 * The two state machines behind a task's policy notices (#2559). An idle task
 * takes no turn for a notice alone, so copies queued at every start filled
 * the rows one delivery reads and kept every later message from it.
 */

/** Whether a policy revision's notice was ever queued. It never goes back to "untold". */
export type Telling = "untold" | "told";

/** An edit always tells; a start tells only what a quit kept from being told. */
export function tell(state: Telling, event: "edit" | "start"): { queue: boolean; next: Telling } {
  return { queue: event === "edit" || state === "untold", next: "told" };
}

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
