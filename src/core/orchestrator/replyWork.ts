import { type Card, cardAnswerer } from "@shared/cards";
import { assignedToFirstmate } from "@shared/routingPolicy";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { liveGates } from "../tasks/taskHolds";
import { TaskService } from "../tasks/taskService";
import type { AskEnding } from "./askEnding";
import type { CrewCore } from "./crewCore";
import { setAsideAsks } from "./firstmateInterrupt";
import { ASKED_WAKES } from "./idleRungs";
import { type IdleTurn, idleTurn } from "./reportSort";

/**
 * Whether the ladder has run out for an idle crewmate, so nothing the app sends
 * moves the task any more: its own card is up (rung 3), or every wake about a
 * request to the first mate went out.
 */
function ladderEnded(
  record: Pick<TaskRecord, "idleSince" | "recoveryRung" | "recoveryCount">,
  turn: IdleTurn,
): boolean {
  if (record.idleSince == null) return false;
  const rung = record.recoveryRung ?? 0;
  return (
    rung >= 3 || (turn === "asked" && rung === 2 && (record.recoveryCount ?? 0) >= ASKED_WAKES)
  );
}

/**
 * Whether anyone still works on a captain's reply under a card
 * (docs/card-threads.md, "A reply nobody answers"). Once nobody does, a card
 * still without its answer asks the captain again (`Card.unanswered`). It
 * reads the record alone: the saved message, the tasks and requests it led to
 * and the lanes. No clock of its own decides it, and nothing here is saved, so
 * work that starts again takes the card back.
 */
export class ReplyWork {
  constructor(
    private readonly core: CrewCore,
    private readonly ending: AskEnding,
  ) {}

  /** For a card whose author owes an answer, by who answers it now (`CardThreads.firstmateAnswers`). */
  unanswered(card: Card, answerer: "firstmate" | "crewmate"): boolean {
    return this.core.options.tasks.readProjection(() =>
      answerer === "firstmate" ? this.leftByFirstmate(card) : this.leftByCrewmate(card),
    );
  }

  /**
   * Every reply the card still owes an answer counts (`CardStore.linesOwed`):
   * it waits as long as work for any of them runs. A newest reply saved with no
   * message of its own says nothing here, but for one a crewmate took and
   * closed its task on.
   */
  private leftByFirstmate(card: Card): boolean {
    const { tasks, cardStore, inbox } = this.core.options;
    const newest = cardStore.newestCaptainMessage(card.id)?.id;
    const replies = tasks.capture.typedAt(card.id, cardStore.linesOwed(card.id, card.lifecycleId));
    if (!replies.some((ask) => ask.typedUnder?.line === newest))
      return newest !== undefined && cardAnswerer(card) === "crewmate";
    const setAside = setAsideAsks(inbox.allFor(FIRSTMATE_RECIPIENT));
    const seen = new Set<string>();
    const atWork = (taskId: string) => this.atWork(taskId, seen);
    return !replies.some((ask) =>
      this.ending.inHand(ask, { stopped: setAside.includes(ask.id), atWork }),
    );
  }

  /**
   * The crewmate has the reply until it stops after it: a reply not taken up
   * yet is on its way, whatever the task did before.
   */
  private leftByCrewmate(card: Card): boolean {
    const record = card.taskId ? this.core.options.tasks.get(card.taskId) : undefined;
    const reply = this.core.options.cardStore.newestCaptainMessage(card.id);
    if (!record || !reply) return false;
    const stopped = Math.max(record.idleSince ?? 0, record.backlogSince ?? 0);
    return stopped > reply.at && !this.busy(record) && this.leftToRest(record);
  }

  /**
   * Whether a task moves without the captain. The first one found at work ends
   * the whole reading, so a task already in `seen` has nobody on it, or is
   * being read and the wait came back on itself: each task is read once,
   * however many wait on it.
   */
  private atWork(taskId: string, seen: Set<string>): boolean {
    const { tasks } = this.core.options;
    if (seen.has(taskId)) return false;
    seen.add(taskId);
    const record = tasks.get(taskId);
    if (!record || TaskService.isClosed(record)) return false;
    const parts = tasks.graph.openChildren(taskId);
    if (parts.some((part) => !TaskService.isDeliveryChild(part) && this.atWork(part.id, seen)))
      return true;
    return record.status === "open" ? this.starts(record, seen) : this.moves(record, seen);
  }

  /** Open work that starts by itself, or whose start already happened: work on request only sits in the backlog. */
  private starts(record: TaskRecord, seen: Set<string>): boolean {
    const { starts, graph } = this.core.options.tasks;
    if (starts.startAttemptOf(record.id)) return true;
    if (assignedToFirstmate(record) && starts.handedToFirstmate(record.id)) return true;
    const { decision, continuation, allowance } = liveGates(record);
    if (record.startPolicy !== "when-ready" || decision) return false;
    // A gate with no time waits for an outside event, which nobody here works on.
    if (continuation) return continuation.until !== undefined;
    if (allowance || graph.flagsOf(record).ready) return true;
    return graph.waitingOn(record.id).some((task) => this.atWork(task.id, seen));
  }

  private moves(record: TaskRecord, seen: Set<string>): boolean {
    if (this.busy(record)) return true;
    if (this.leftToRest(record)) return false;
    const posture = this.core.postures.workPosture(record);
    if (posture.state === "active") return true;
    if (posture.maintainers || posture.outside !== undefined) return false;
    if (this.turnOf(record) === "captain") return false;
    if (posture.reason !== "dependency") return true;
    const { taskWaits } = this.core.ladder;
    const waits = [...taskWaits.unstartedWaits(record), ...taskWaits.underwayWaits(record)];
    return waits.length === 0 || waits.some((task) => this.atWork(task.id, seen));
  }

  /** Its crewmate runs, or news of it is with the first mate, whose turn may still act on it. */
  private busy(record: TaskRecord): boolean {
    return (
      record.activity === "running" ||
      record.activity === "starting" ||
      this.core.options.inbox.holdsUnhandled(FIRSTMATE_RECIPIENT, record.id)
    );
  }

  /** Nothing starts its crewmate again by itself: it went back to the backlog, or the app's reminders ran out. */
  private leftToRest(record: TaskRecord): boolean {
    // Words sent to it in the backlog are still on their way to its crewmate.
    if (record.backlogSince != null) return this.core.facts.admitted(record.id) === undefined;
    return ladderEnded(record, this.turnOf(record));
  }

  private turnOf(record: TaskRecord): IdleTurn {
    return idleTurn(this.core.ladder.witnesses(record.id, this.core.now()));
  }
}
