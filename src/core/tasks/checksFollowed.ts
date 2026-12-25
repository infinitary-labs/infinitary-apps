import { WATCH_LIMIT_MS } from "../orchestrator/watchQueue";
import type { TaskDelivery } from "../storage/taskRecords";

/**
 * The running checks whose next news the app brings, so a task waiting on
 * them is moving and nobody is asked to act: a standing check watch, or
 * checks running on past their watch's bound, which the quiet refresh reads
 * (docs/forge.md, "Told once at the bound"). Every reader of "the app
 * watches these checks" asks here, never `ciWatch` alone.
 *
 * Past the bound it takes a good reading since the crewmate was told, and
 * ends 24 hours after the watch began, as every watch does, so a run that
 * never ends is not quiet forever.
 */
export function checksFollowed(
  delivery: TaskDelivery | null | undefined,
): { head: string; since: number; nextAt?: number } | undefined {
  if (delivery?.ciWatch) return delivery.ciWatch;
  const told = delivery?.ciToldRunning;
  if (!told || told.head !== delivery?.headSha) return undefined;
  if (delivery.ci === "merged" || delivery.ci === "no-pr" || delivery.checks?.problem)
    return undefined;
  const readAt = delivery.ciAt ?? 0;
  return readAt >= told.at && readAt - told.since < WATCH_LIMIT_MS
    ? { head: told.head, since: told.since }
    : undefined;
}
