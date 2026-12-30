import { type Card, cardAnswerer } from "@shared/cards";
import { assignedToFirstmate } from "@shared/routingPolicy";
import type { WorkPosture } from "@shared/workPosture";
import type { CardStore } from "../storage/cardStore";
import { FIRSTMATE_RECIPIENT, type InboxStore } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { liveGates } from "../tasks/taskHolds";
import { TaskService } from "../tasks/taskService";
import type { AskEnding } from "./askEnding";
import { setAsideAsks } from "./firstmateInterrupt";
import { ladderEnded } from "./idleLadder";
import { idleTurn, type Witnesses } from "./reportSort";

/** What the reading asks of the supervisor that composes it. */
export type ReplyWorkHost = {
  tasks: TaskService;
  cardStore: Pick<CardStore, "newestCaptainMessage">;
  inbox: Pick<InboxStore, "allFor" | "holdsUnhandled">;
  ending: AskEnding;
  /** What a task's dot shows (`WorkPostures.workPosture`). */
  posture(record: TaskRecord): WorkPosture;
  witnesses(taskId: string): Witnesses;
  /** The live work a task waits on, started or not (`IdleLadder.unstartedWaits`, `underwayWaits`). */
  waits(record: TaskRecord): readonly TaskRecord[];
  /** Whether words sent to a task in the backlog are still on their way to its crewmate (`CrewFacts.admitted`). */
  admitted(taskId: string): boolean;
};

/**
 * Whether anyone still works on a captain's reply under a card
 * (docs/card-threads.md, "A reply nobody answers"). Once nobody does, a card
 * still without its answer asks the captain again (`Card.unanswered`). It
 * reads the record alone: the saved message, the tasks and requests it led to
 * and the lanes. No clock of its own decides it, and nothing here is saved, so
 * work that starts again takes the card back.
 */
export class ReplyWork {
  constructor(private readonly host: ReplyWorkHost) {}

  /** For a card whose author owes an answer, by who answers it now (`CardThreads.firstmateAnswers`). */
  unanswered(card: Card, answerer: "firstmate" | "crewmate"): boolean {
    return this.host.tasks.readProjection(() =>
      answerer === "firstmate" ? this.leftByFirstmate(card) : this.leftByCrewmate(card),
    );
  }

  /**
   * Every reply since the last answered one counts: the card waits as long as
   * work for any of them runs. A newest reply saved with no message of its own
   * says nothing here, but for one a crewmate took and closed its task on.
   */
  private leftByFirstmate(card: Card): boolean {
    const { tasks, cardStore, inbox, ending } = this.host;
    const newest = cardStore.newestCaptainMessage(card.id)?.id;
    const replies = tasks.capture.repliesWaiting(card.id);
    if (!replies.some((ask) => ask.typedUnder?.line === newest))
      return newest !== undefined && cardAnswerer(card) === "crewmate";
    const setAside = setAsideAsks(inbox.allFor(FIRSTMATE_RECIPIENT));
    return !replies.some(
      (ask) => !setAside.includes(ask.id) && ending.inHand(ask, (taskId) => this.atWork(taskId)),
    );
  }

  /**
   * The crewmate has the reply until it stops after it: a reply not taken up
   * yet is on its way, whatever the task did before.
   */
  private leftByCrewmate(card: Card): boolean {
    const record = card.taskId ? this.host.tasks.get(card.taskId) : undefined;
    const reply = this.host.cardStore.newestCaptainMessage(card.id);
    if (!record || !reply) return false;
    const stopped = Math.max(record.idleSince ?? 0, record.backlogSince ?? 0);
    return stopped > reply.at && !this.busy(record) && this.leftToRest(record);
  }

  /** Whether a task moves without the captain; `path` ends a wait that comes back on itself. */
  private atWork(taskId: string, path: ReadonlySet<string> = new Set()): boolean {
    const { tasks } = this.host;
    const record = tasks.get(taskId);
    if (!record || TaskService.isClosed(record) || path.has(taskId)) return false;
    const on = new Set([...path, taskId]);
    const parts = tasks.graph.openChildren(taskId);
    if (parts.some((part) => !TaskService.isDeliveryChild(part) && this.atWork(part.id, on)))
      return true;
    return record.status === "open" ? this.starts(record, on) : this.moves(record, on);
  }

  /** Open work that starts by itself, or whose start already happened: work on request only sits in the backlog. */
  private starts(record: TaskRecord, path: ReadonlySet<string>): boolean {
    const { starts, graph } = this.host.tasks;
    if (starts.startAttemptOf(record.id)) return true;
    if (assignedToFirstmate(record) && starts.handedToFirstmate(record.id)) return true;
    const { decision, continuation, allowance } = liveGates(record);
    if (record.startPolicy !== "when-ready" || decision) return false;
    // A gate with no time waits for an outside event, which nobody here works on.
    if (continuation) return continuation.until !== undefined;
    if (allowance || graph.flagsOf(record).ready) return true;
    return graph.waitingOn(record.id).some((task) => this.atWork(task.id, path));
  }

  private moves(record: TaskRecord, path: ReadonlySet<string>): boolean {
    if (this.busy(record)) return true;
    if (this.leftToRest(record)) return false;
    const posture = this.host.posture(record);
    if (posture.state === "active") return true;
    if (posture.maintainers || posture.outside !== undefined) return false;
    if (idleTurn(this.host.witnesses(record.id)) === "captain") return false;
    if (posture.reason !== "dependency") return true;
    const waits = this.host.waits(record);
    return waits.length === 0 || waits.some((task) => this.atWork(task.id, path));
  }

  /** Its crewmate runs, or news of it is with the first mate, whose turn may still act on it. */
  private busy(record: TaskRecord): boolean {
    return (
      record.activity === "running" ||
      record.activity === "starting" ||
      this.host.inbox.holdsUnhandled(FIRSTMATE_RECIPIENT, record.id)
    );
  }

  /** Nothing starts its crewmate again by itself: it went back to the backlog, or the app's reminders ran out. */
  private leftToRest(record: TaskRecord): boolean {
    if (record.backlogSince != null) return !this.host.admitted(record.id);
    return ladderEnded(record, idleTurn(this.host.witnesses(record.id)));
  }
}
