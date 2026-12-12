import type { InboxStore } from "../storage/inboxStore";
import type { TaskRuntime } from "./crewRuntime";

/**
 * One crewmate's turn stops where nothing is lost, as for an update: the
 * calls it runs finish and keep their results, and a `turn-resumed` row on
 * its lane carries it on once what stopped it lets it go on. Its end is a
 * pause, never a failure (`turnComplete`). This Mac cannot ask a session on
 * another computer for its safe stop: its abort ends a call still waiting
 * on this Mac, as Interrupt does (docs/helper.md, "Lost contact").
 */
export function stopTurnSafely(
  inbox: Pick<InboxStore, "enqueue">,
  task: TaskRuntime,
  stopped: "cost-limit" | "account",
): void {
  const session = task.session;
  if (!session) return;
  const row = inbox.enqueue(task.id, { facts: { kind: "turn-resumed", stopped } });
  task.turn.hold(stopped === "account" ? { row, account: true } : { row, cost: true });
  const done = session.stopSafely ? session.stopSafely() : session.abort();
  void Promise.resolve(done).catch((caught: unknown) => {
    console.warn(`[crew] a turn could not be stopped safely (${stopped}):`, caught);
  });
}
