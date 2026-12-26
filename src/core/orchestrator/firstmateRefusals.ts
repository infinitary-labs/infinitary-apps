import type { ModelSession } from "../session/session";
import { FIRSTMATE_RECIPIENT, type InboxStore, STUCK_REFUSAL_LIMIT } from "../storage/inboxStore";
import type { TurnEnd } from "./firstmateTurn";
import type { RefusedModels } from "./refusedModels";

/** What the seat answers the refusals about (`FirstmateSeat`). */
export type RefusalsHost = {
  readonly refusedModels: RefusedModels;
  /** The account a turn runs on, or its provider for a seat on none (`RefusedModels`). */
  refusalAccount(model: { provider: string }): string;
  /** The captain chose another model or account while the turn ran, and the next idle boundary takes it. */
  choiceWaits(): boolean;
  /** Asks on the failure card once nothing but the captain starts another try. */
  raiseRefusedCard(error: string): void;
};

/**
 * The first mate's lane stuck at its provider (docs/inbox.md, "The first
 * mate stuck on a refused model"): the third refusal in a row in the same
 * words stops the retry, keeps the lane's rows and asks on the failure card.
 * The count is the lane's, not a row's, since every wake that arrives
 * between two tries starts a turn too.
 */
export class FirstmateRefusals {
  constructor(
    private readonly inbox: InboxStore,
    private readonly host: RefusalsHost,
  ) {}

  /** How many in a row this refusal makes, read before the turn's rows are released and their counts written over. */
  met(words: string): { words: string; inARow: number } {
    return { words, inARow: this.inbox.laneRefusals(FIRSTMATE_RECIPIENT, words) + 1 };
  }

  /** After the ended turn's rows went back to the lane: `holdStuck` keeps the rows that wait there. */
  turnEnded(session: ModelSession, end: TurnEnd): void {
    const model = session.modelRef();
    if (end.kind === "clean") {
      if (model) this.host.refusedModels.answered(this.host.refusalAccount(model), model.id);
      return;
    }
    const { refusal, error } = end.failure;
    if (!refusal) {
      this.inbox.setLaneRefusals(FIRSTMATE_RECIPIENT);
      return;
    }
    if (model) this.host.refusedModels.note(this.host.refusalAccount(model), model.id);
    // The next turn asks the model or account just chosen, which refused nothing yet.
    if (this.host.choiceWaits()) {
      this.inbox.endOutage(FIRSTMATE_RECIPIENT);
      return;
    }
    this.inbox.setLaneRefusals(FIRSTMATE_RECIPIENT, refusal);
    if (refusal.inARow < STUCK_REFUSAL_LIMIT) return;
    this.inbox.holdStuck(FIRSTMATE_RECIPIENT);
    this.host.raiseRefusedCard(error ?? "");
  }

  /** Retry makes the lane due now and keeps a count of refusals, so one stuck at its provider gets one try. */
  retry(): void {
    if (this.inbox.unstick(FIRSTMATE_RECIPIENT)) return;
    if (!this.inbox.retryRefused(FIRSTMATE_RECIPIENT)) this.inbox.endOutage(FIRSTMATE_RECIPIENT);
  }
}
