import type { CutOff } from "@shared/authFailure";
import { commandWaitedOn } from "@shared/plainProblem";
import { background } from "../background";
import { isOutputCapError } from "../session/bounds";
import type { CutFacts } from "../session/session";
import { FIRSTMATE_RECIPIENT, type InboxRow } from "../storage/inboxStore";
import { AWAKE_BEFORE_TRY_MS, inboxBackoffMs } from "../storage/laneHolds";
import type { FirstmateAgentOptions } from "./firstmateAgentOptions";
import type { FirstmateSeat } from "./firstmateSeat";
import type { TurnEnd } from "./firstmateTurn";

/** Answers in a row the model began and did not finish after which the lane is stuck. */
export const UNFINISHED_TO_STOP = 2;

/** What the tries ask of the agent and its seat. */
export type FirstmateTriesHost = {
  now(): number;
  /** A turn runs, or none ever will again. */
  busy(): boolean;
  /** A paused seat's card and its way back decide, never this wait. */
  seat: Pick<FirstmateSeat, "paused" | "choiceWaits" | "name" | "reaches">;
  drain(): Promise<void>;
};

/**
 * Whether the model began this failed turn's answer and did not finish it: a
 * time limit cut it while its provider answered and the computer was awake
 * (`CutFacts`), or the provider or the output cap ended it. Everything else,
 * a limit with no facts beside it included, is an outage.
 */
export function unfinishedAnswer(
  error: string,
  { cut, cutOff }: { cut?: CutFacts; cutOff?: CutOff },
): boolean {
  if (cutOff || commandWaitedOn(error) !== undefined) return false;
  if (cut) return cut.began && !cut.slept && cut.reached;
  return (
    /max_time_limit|internal error during token generation/i.test(error) || isOutputCapError(error)
  );
}

/**
 * When the first mate's lane tries again after a failed turn, and when it
 * stops (docs/firstmate-runaway-hardening.md, point 5; docs/inbox.md, "The
 * honest retry"). Two answers in a row that the model began and did not finish
 * make the lane stuck. Any other failure neither counts nor clears: the whole
 * lane waits out its backoff, counted in time awake, and a connection to the
 * model's address, tried once a minute, ends the wait early once it fails no more.
 */
export class FirstmateTries {
  /** The last check could not reach the model's address. */
  private unreached = false;
  private checking = false;
  /** The computer's sleep as last read. */
  private sleptMs: number;
  /** A try brought forward waits for this, a minute after the computer woke. */
  private awakeBy = 0;

  constructor(
    private readonly options: Pick<FirstmateAgentOptions, "inbox" | "settings" | "sleptMs">,
    private readonly host: FirstmateTriesHost,
  ) {
    this.sleptMs = options.sleptMs?.() ?? 0;
  }

  private get holds() {
    return this.options.inbox.holds;
  }

  private unfinished(): number {
    const { of, unfinished } = this.options.settings.getFirstmateTries();
    return of === this.host.seat.name() ? unfinished : 0;
  }

  /** Whether one more unfinished answer stops the lane, for the card its failure raises. */
  stopsNext(): boolean {
    return this.unfinished() + 1 >= UNFINISHED_TO_STOP && !this.host.seat.choiceWaits();
  }

  /** Read before a failed turn's rows go back: the wait of the rows it did not take. */
  standing(): number | undefined {
    return this.holds.waitsUntil(FIRSTMATE_RECIPIENT);
  }

  /**
   * The failed turn's rows are back on the lane, and so are its words, just
   * parked as `words`: the lane waits for its next try as one.
   */
  wait(words: number[], standing: number | undefined, notBefore: number | undefined): void {
    this.options.inbox.markDelivered(words);
    this.holds.releaseAfterProviderFailure(words, notBefore !== undefined ? { notBefore } : {});
    this.holds.waitTogether(FIRSTMATE_RECIPIENT, {
      ...(standing !== undefined ? { standing } : {}),
      ...(notBefore !== undefined ? { notBefore } : {}),
    });
  }

  /** After the ended turn's rows went back to the lane, as `FirstmateRefusals.turnEnded`. */
  turnEnded(end: TurnEnd, unfinished: boolean): void {
    if (end.kind === "clean") {
      this.startOver();
      return;
    }
    const counted = this.unfinished();
    const keep = (count: number) =>
      this.options.settings.setFirstmateTries({
        unfinished: count,
        of: this.host.seat.name(),
        triedAt: this.host.now(),
      });
    if (!unfinished) {
      keep(counted);
      return;
    }
    // The next turn asks the model or account just chosen, which left nothing unfinished.
    if (this.host.seat.choiceWaits()) {
      this.holds.endOutage(FIRSTMATE_RECIPIENT);
      keep(0);
      return;
    }
    if (counted + 1 < UNFINISHED_TO_STOP) {
      keep(counted + 1);
      return;
    }
    this.holds.holdStuck(FIRSTMATE_RECIPIENT);
    // What ends the hold starts the count again; a turn that left no row to hold keeps it.
    keep(this.holds.stuck(FIRSTMATE_RECIPIENT) ? 0 : counted);
  }

  /** An answer, Retry or a new sign-in: nothing counts any more, and nothing is known of the connection. */
  startOver(): void {
    this.unreached = false;
    const { unfinished } = this.options.settings.getFirstmateTries();
    if (unfinished > 0) this.options.settings.setFirstmateTries({ unfinished: 0 });
  }

  /**
   * Whether the lane waits on: its next try is still to come, and no message
   * of the captain's, which gets one try at once while the provider can be
   * reached, is there to ask for one.
   */
  waits(rows: readonly InboxRow[]): boolean {
    if (!this.waiting()) return false;
    return (
      this.unreached ||
      !rows.some((row) => row.origin === "captain" && row.failures === 0 && row.attempts === 0)
    );
  }

  /** The captain's message waits with the lane, and goes first once the model can be reached. */
  holdsWords(): boolean {
    return this.unreached && this.waiting();
  }

  private waiting(): boolean {
    this.noteSleep();
    const until = this.holds.waitsUntil(FIRSTMATE_RECIPIENT);
    return until !== undefined && until > this.host.now() && this.host.seat.paused === undefined;
  }

  private noteSleep(): void {
    const sleptMs = this.options.sleptMs?.() ?? 0;
    const ms = sleptMs - this.sleptMs;
    if (ms <= 0) return;
    this.sleptMs = sleptMs;
    this.awakeBy = this.host.now() + AWAKE_BEFORE_TRY_MS;
    this.holds.sleptThrough(FIRSTMATE_RECIPIENT, ms);
  }

  /** Once a tick, and only while the lane waits out an outage: whether the model can be reached. */
  check(): void {
    if (this.host.busy()) return;
    // A try that failed while nothing could be reached leaves that known for the next wait.
    if (this.standing() === undefined) this.unreached = false;
    if (!this.waiting()) return;
    if (this.checking) return;
    this.checking = true;
    const checked = this.host.seat
      .reaches()
      .catch(() => undefined)
      .then((reached) => {
        this.checking = false;
        const before = this.unreached;
        this.unreached = reached === false;
        if (!before || this.unreached) return;
        if (reached) {
          const { triedAt = 0 } = this.options.settings.getFirstmateTries();
          this.holds.bringForward(
            FIRSTMATE_RECIPIENT,
            Math.max(this.host.now(), triedAt + inboxBackoffMs(1), this.awakeBy),
          );
        }
        background.start("try-again-when-reached", this.host.drain());
      });
    background.start("check-model-address", checked);
  }
}
