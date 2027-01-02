import { sameBudget } from "@shared/budget";
import { CLAUDE_ACCESS_RENEW_WORDS } from "@shared/claudeAccess";
import { FACT_GAP } from "@shared/factGap";
import { gatewayWayText } from "@shared/gatewayRefusal";
import * as m from "@shared/i18n/messages.generated";
import type { QuotaSnapshotView } from "@shared/quota";
import type { ModelSession } from "../session/session";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { FirstmatePaused } from "../storage/settingsStore";
import type { FirstmateAgentOptions } from "./firstmateAgent";
import { otherModelFor } from "./firstmateModelPick";
import type { FirstmateSeatHost } from "./firstmateSeatHost";
import {
  creditsOfferSentence,
  FIRSTMATE_MOVE_BACK_CARD_ID,
  FIRSTMATE_SIGN_IN_CARD_ID,
  type FirstmatePauseCard,
  savedResetsWords,
  spentAttemptOf,
} from "./hostCards";
import type { LocalOrchestratorSeat } from "./localOrchestrator";
import {
  allowanceCheckLine,
  budgetSpentBody,
  type SeatPause,
  seatPausedLine,
  spendingLimitBody,
  takesAttempt,
} from "./seat";

/**
 * The feed line once the seat moves by itself to another account of the
 * same provider (ladder rung 1, or off credits): the account it moved to,
 * and why.
 */
export function seatSiblingLine(to: string, why: string): string {
  return `Your first mate moved to ${to} - ${why}`;
}

/**
 * The paused seat (docs/architecture.md §16 "A paused seat"), which
 * `FirstmateSeat` extends: the ladder for an account that cannot serve, the
 * pause and its card, the way back, and the captain's answers to them.
 */
export abstract class FirstmatePausedSeat {
  protected abstract readonly options: FirstmateAgentOptions;
  protected abstract readonly host: FirstmateSeatHost;
  protected abstract localSeat: LocalOrchestratorSeat | undefined;
  abstract session: ModelSession | undefined;
  abstract boundAccountId: string | undefined;
  abstract boundSeat: { identity: string; provider: string; model: string } | undefined;
  protected abstract providerNameOf(providerId: string): string;
  abstract rebind(accountId: string, note?: string): Promise<ModelSession | undefined>;

  /**
   * The pause the seat is in (W1 S9, docs/architecture.md §16 "A paused
   * seat"): the bound account and the class admission found, and where the
   * card offered to move, so the pause's feed line, ledger row and card go
   * out once and the way back is noticed on the tick. Durable (a settings
   * row), so a restart neither repeats them nor leaves the card up once the
   * account serves again.
   */
  get paused(): FirstmatePaused | undefined {
    return this.options.settings.getFirstmatePaused() ?? undefined;
  }

  set paused(paused: FirstmatePaused | undefined) {
    this.options.settings.setFirstmatePaused(paused ?? null);
  }

  /**
   * The ladder for a seat whose account cannot serve (docs/architecture.md
   * §16 "A paused seat"), the same for every class and every backend (the
   * owner's Q5 a). Rung 1: a sibling of the same provider - same model,
   * the system working - is a feed line, not a card. Otherwise the seat
   * pauses: rung 2 asks by card to move to another provider with headroom,
   * rung 3 says it waits. Nothing moves or retries until the captain
   * clicks, and the durable inbox keeps every word meanwhile.
   */
  protected async climbLadder(
    accountId: string,
    pause: SeatPause,
  ): Promise<ModelSession | undefined> {
    const flagship = this.options.flagship;
    if (!flagship) return undefined;
    const label = flagship.labelOf(accountId);
    // A removed account has no siblings of its own: the model's provider does.
    const provider = this.options.settings.getFirstmateModel()?.provider;
    const derived = !label && provider ? flagship.deriveForProvider(provider) : undefined;
    const sibling =
      flagship.sibling(accountId) ??
      (derived ? { id: derived, label: flagship.labelOf(derived) ?? derived } : undefined);
    if (sibling) {
      flagship.record("rebound", sibling.id, [
        `${label ?? accountId}: ${pause.class}`,
        `picked ${sibling.label}: an account of the same provider that can serve`,
      ]);
      const why =
        label && pause.class !== "unavailable"
          ? flagship.pauseSentence(accountId, pause)
          : "its previous account is no longer available.";
      // What the cut-off turn read was held for this account's reset or
      // sign-in; the sibling serves it now (INF-8296).
      this.options.inbox.holds.endOutage(FIRSTMATE_RECIPIENT);
      return this.rebind(sibling.id, seatSiblingLine(sibling.label, why));
    }
    // No sibling has room: a saved reset may end the pause, when the account's
    // switch is on and it beats waiting; a higher reading then resumes the seat.
    if (pause.class === "no_headroom") this.options.savedResetsSpent?.(accountId);
    this.pauseSeat(accountId, pause);
    return undefined;
  }

  /**
   * The seat pauses on this account: the pause card for its class and rung,
   * and - once per pause - its feed line and ledger row. The seat lets go
   * of a client that holds the account's sign-in, so its health can be read
   * while nothing runs; the next admitted turn attaches again.
   */
  private pauseSeat(accountId: string, pause: SeatPause): void {
    const flagship = this.options.flagship;
    if (!flagship) return;
    const providerId =
      flagship.providerOf(accountId) ?? this.options.settings.getFirstmateModel()?.provider;
    const providerName = providerId ? flagship.providerNameOf(providerId) : "its provider";
    const other = this.moveOption(accountId, providerId, pause);
    const previous = this.paused;
    const fresh =
      previous?.accountId !== accountId ||
      previous.class !== pause.class ||
      !sameBudget(previous.budget, pause.budget) ||
      previous.move !== other?.providerId;
    if (fresh) {
      this.attemptOffered = undefined;
      this.paused = {
        accountId,
        class: pause.class,
        ...(other ? { move: other.providerId } : {}),
        ...(pause.budget ? { budget: pause.budget } : {}),
      };
    }
    void this.session?.detach();
    // The pause card speaks for a lost sign-in: the generic sign-in card a
    // failed turn raised before the proof came is not a second card for it,
    // unless a reply under it still waits for the first mate's answer.
    this.options.supervisor.cards.hostCards.clearAuthDecisionCard(FIRSTMATE_SIGN_IN_CARD_ID);
    const card = this.pauseCard(accountId, pause);
    if (!fresh) {
      // The same pause: its card stands, revised in place if its words
      // moved, without recreating a card removed by a choice or withdrawal.
      this.options.supervisor.cards.hostCards.addFirstmatePauseCard(card, { reviseOnly: true });
      return;
    }
    // A changed pause is a new question: the old card's is gone.
    if (previous) this.options.supervisor.cards.hostCards.withdrawFirstmatePauseCards("superseded");
    const sentence = flagship.pauseSentence(accountId, pause);
    this.options.broadcastEvent({
      type: "firstmate_note",
      text: seatPausedLine(pause.class, sentence, providerId ? providerName : "Its provider"),
    });
    flagship.record(other ? "move-offered" : "paused", accountId, [
      `${flagship.labelOf(accountId) ?? accountId}: ${pause.class}`,
      ...(other ? [`offered ${other.providerName}: it can serve`] : ["nothing else can serve"]),
    ]);
    this.options.supervisor.cards.hostCards.addFirstmatePauseCard(card);
  }

  private pauseCard(accountId: string, pause: SeatPause): FirstmatePauseCard {
    const flagship = this.options.flagship;
    const providerId =
      flagship?.providerOf(accountId) ?? this.options.settings.getFirstmateModel()?.provider;
    const providerName =
      providerId && flagship ? flagship.providerNameOf(providerId) : "its provider";
    const other = this.moveOption(accountId, providerId, pause);
    const access = flagship?.accessOf(accountId);
    const gateway = pause.class === "signed_out" && flagship?.gatewayRefusal(accountId);
    const credits = pause.class === "no_headroom" ? flagship?.creditsOffer(accountId) : undefined;
    return {
      pause: pause.class,
      ...(access ? { access } : {}),
      ...(gateway ? { gateway } : {}),
      body: this.pauseCardBody(accountId, pause, providerName, other?.providerName),
      ...(flagship?.labelOf(accountId) ? { accountId } : {}),
      providerName,
      ...(other ? { move: other } : {}),
      ...(pause.model ? { modelHeld: true } : {}),
      ...(pause.budget ? { budget: true } : {}),
      ...(pause.spendingLimit ? { spendingLimit: true } : {}),
      ...(this.rechecking ? { checking: true } : {}),
      ...(this.offersAttempt(accountId, pause) ? { attempt: true } : {}),
      ...(credits ? { credits } : {}),
      ...(pause.class === "no_headroom" && flagship?.savedResetsNow(accountId)
        ? { savedResets: true }
        : {}),
    };
  }

  /**
   * Where a paused seat could move, asked on its card: for a credits-only
   * model held alone, another model of the same account (a model change,
   * so it asks); otherwise another provider that can serve (rung 2).
   * `providerId` names one model as `provider/model` for the move.
   */
  private moveOption(
    accountId: string,
    providerId: string | undefined,
    pause: SeatPause,
  ): { providerId: string; providerName: string } | undefined {
    const flagship = this.options.flagship;
    if (!flagship) return undefined;
    const current = this.options.settings.getFirstmateModel();
    if (pause.model && current) {
      const to = otherModelFor(this.options, current, (model) =>
        flagship.modelHeld(accountId, model.id),
      );
      return to
        ? {
            providerId: `${to.provider}/${to.id}`,
            providerName: this.options.modelName?.(to) ?? to.id,
          }
        : undefined;
    }
    return flagship.otherWayOn(providerId, pause.class);
  }

  /** What a pause card says: what stopped the seat, what is kept, and what it asks. */
  private pauseCardBody(
    accountId: string,
    pause: SeatPause,
    providerName: string,
    moveTo: string | undefined,
  ): string {
    const flagship = this.options.flagship;
    if (!flagship) return "";
    const providerId = flagship.providerOf(accountId);
    if (pause.budget) return budgetSpentBody(flagship.pauseSentence(accountId, pause), moveTo);
    if (pause.spendingLimit) {
      const sentence = flagship.pauseSentence(accountId, pause);
      return spendingLimitBody(sentence, providerName, moveTo, this.rechecking);
    }
    if (pause.class === "no_headroom") {
      const summary = providerId ? flagship.exhaustionSummary(providerId) : undefined;
      // One account (Claude has one login ever) is named, never counted.
      const spent =
        providerId && !pause.model && flagship.accountCount(providerId) > 1
          ? `Your first mate's ${providerName} accounts have used up their allowance (${summary}).`
          : flagship.pauseSentence(accountId, pause);
      const checked = `${this.allowanceCheckWords(accountId)}${
        this.offersAttempt(accountId, pause)
          ? ` ${m.cardSpentTryOnce({ provider: providerName })}`
          : ""
      }`;
      const resets = this.savedResetsWords(accountId, providerName);
      const offer = flagship.creditsOffer(accountId);
      if (offer?.unknown) return `${spent} ${creditsOfferSentence(offer)}${checked}${resets}`;
      if (offer)
        return `${spent} ${creditsOfferSentence(offer)} Your messages are kept, and your first mate and crew wait until then unless you keep going on credits.${checked}${resets}`;
      if (pause.model)
        return moveTo
          ? `${spent} ${m.cardModelCreditsOthers()}${checked} ${m.cardModelCreditsMove({ model: moveTo })}`
          : `${spent} ${m.cardModelCreditsWaits()}${checked}`;
      return moveTo
        ? `${spent} Your messages are kept.${checked}${resets} Move your first mate to ${moveTo} until then?`
        : `No connected account has allowance left for your first mate right now${
            summary ? ` (${summary})` : ""
          }. Your messages are kept. It will resume when one resets.${checked}${resets}`;
    }
    if (pause.class === "unavailable" && !moveTo) {
      return "Your first mate's account was disconnected and no other account can serve it. Connect an account to continue.";
    }
    const said =
      pause.class === "refused"
        ? `${providerName} is not answering your first mate right now, and your messages are kept. If something on your ${providerName} account needed fixing, such as billing, fix it there first.`
        : `${flagship.pauseSentence(accountId, pause)} Your messages are kept.`;
    if (moveTo) return `${said} Move your first mate to ${moveTo} in the meantime?`;
    if (pause.class === "refused") return `${said} Then choose Try ${providerName} again.`;
    if (pause.class === "signed_out") {
      const gateway = flagship.gatewayRefusal(accountId);
      if (gateway) return `${said} ${gatewayWayText(gateway)}`;
      const access = flagship.accessOf(accountId);
      return access
        ? `${said} ${CLAUDE_ACCESS_RENEW_WORDS[access]}`
        : `${said} Your first mate picks them up once you sign in.`;
    }
    return `${said} Your first mate picks them up once it can run.`;
  }

  /**
   * The seat account's saved resets that would apply now, with a leading
   * space, for the spent-allowance card (docs/quota.md, "Saved resets"):
   * named as its Settings row names it, with a link to where it is used.
   */
  private savedResetsWords(accountId: string, providerName: string): string {
    const flagship = this.options.flagship;
    const resets = flagship?.savedResetsNow(accountId);
    if (!flagship || !resets) return "";
    const label = flagship.labelOf(accountId);
    const account = label ? `${providerName}${FACT_GAP}${label}` : providerName;
    return ` ${savedResetsWords({ account, ...resets })}`;
  }

  /**
   * When the spent allowance was last read and who is signed in, with a
   * leading space, for the pause card: a person who switched accounts
   * elsewhere sees whether the reading is the new one. A reading that could
   * not be taken says so, never that the allowance is still spent.
   */
  private allowanceCheckWords(accountId: string): string {
    const flagship = this.options.flagship;
    if (!flagship) return "";
    return allowanceCheckLine(flagship.allowanceCheck(accountId), this.rechecking);
  }

  /**
   * The paused seat's account serves again (the way back, W1 S9): a feed
   * line, the ledger row, and the pause cards go - nothing moved, so there
   * is nothing to ask. A pause on an account the seat is no longer bound
   * to simply ends: its question is gone.
   */
  protected servesAgain(): void {
    // Whatever pause card is up - one a previous run left, too - asks a
    // question that is gone. Taking one down is idempotent.
    this.options.supervisor.cards.hostCards.withdrawFirstmatePauseCards("serves again");
    this.attemptOffered = undefined;
    const paused = this.paused;
    if (!paused) return;
    this.paused = undefined;
    const flagship = this.options.flagship;
    if (!flagship || paused.accountId !== this.seatAccount()) return;
    this.options.supervisor.cards.hostCards.clearAuthDecisionCard(FIRSTMATE_SIGN_IN_CARD_ID);
    // What waited out the pause is due now, whatever its backoff said.
    this.options.inbox.holds.endOutage(FIRSTMATE_RECIPIENT);
    const label = flagship.labelOf(paused.accountId) ?? "its account";
    flagship.record("serves-again", paused.accountId, [`${label}: no longer ${paused.class}`]);
    this.options.broadcastEvent({
      type: "firstmate_note",
      text: `Your first mate is answering again on ${label}.`,
    });
  }

  /**
   * The seat's way back, read on the shared tick and a quota refresh (W1
   * S9): a paused seat whose account serves again resumes - its feed line,
   * then the next drain - and a seat the captain moved off an account that
   * serves again is offered the move back, once, by card. Nothing moves on
   * its own.
   */
  checkSeat(): void {
    const flagship = this.options.flagship;
    if (!flagship || this.localSeat) return;
    const paused = this.paused;
    if (paused && (paused.accountId !== this.seatAccount() || !flagship.pause(paused.accountId))) {
      this.servesAgain();
    }
    // An allowance reading can settle whose refusal stands while the kept
    // message still backs off, so no drain comes to revise the open card.
    this.showStandingCard("signed_out", { reviseOnly: true });
    const movedFrom = this.options.settings.getFirstmateMovedFrom();
    if (!movedFrom) return;
    if (!flagship.labelOf(movedFrom.accountId)) {
      // The account it left is gone: there is nowhere to move back to.
      this.options.settings.setFirstmateMovedFrom(null);
      this.options.supervisor.cards.hostCards.withdrawHostCard(
        FIRSTMATE_MOVE_BACK_CARD_ID,
        "account removed",
      );
      return;
    }
    const back = !flagship.pause(movedFrom.accountId);
    if (back && !movedFrom.offered) {
      const label = flagship.labelOf(movedFrom.accountId) ?? movedFrom.accountId;
      const providerName = flagship.providerNameOf(movedFrom.providerId);
      const boundCurrent = this.boundSeat
        ? this.providerNameOf(this.boundSeat.provider)
        : undefined;
      const currentProviderId = this.currentProviderId();
      const current = currentProviderId ? this.providerNameOf(currentProviderId) : undefined;
      this.options.settings.setFirstmateMovedFrom({ ...movedFrom, offered: true });
      flagship.record("move-back-offered", movedFrom.accountId, [
        `${label}: no longer ${movedFrom.class}`,
      ]);
      this.options.broadcastEvent({
        type: "firstmate_note",
        text: m.cardMoveBackReady({ account: label }),
      });
      this.options.supervisor.cards.hostCards.addFirstmateMoveBackCard({
        providerId: movedFrom.providerId,
        providerName,
        ...(current ? { currentProviderName: current } : {}),
        body: boundCurrent
          ? m.cardMoveBackBody({ account: label, current: boundCurrent })
          : m.cardMoveBackBodyNoCurrent({ account: label }),
      });
    } else if (!back && movedFrom.offered) {
      // It stopped serving again before the captain chose: the offer is stale.
      this.options.settings.setFirstmateMovedFrom({ ...movedFrom, offered: false });
      this.options.supervisor.cards.hostCards.withdrawHostCard(
        FIRSTMATE_MOVE_BACK_CARD_ID,
        "stopped serving",
      );
    }
  }

  protected seatAccount(): string | undefined {
    return this.boundAccountId ?? this.options.settings.getFirstmateAccount() ?? undefined;
  }

  protected currentProviderId(): string | undefined {
    const account = this.seatAccount();
    return (
      this.boundSeat?.provider ??
      this.options.settings.getFirstmateModel()?.provider ??
      (account ? this.options.flagship?.providerOf(account) : undefined)
    );
  }

  /**
   * The move-back card's "Stay on <current provider>" (INF-9313): clears
   * `firstmate-moved-from` and withdraws the card, exactly as a Settings pick
   * does, so later recoveries raise nothing until a new move off a paused
   * account writes `firstmate-moved-from` again.
   */
  declineMoveBack(): void {
    const movedFrom = this.options.settings.getFirstmateMovedFrom();
    this.options.supervisor.cards.hostCards.withdrawHostCard(
      FIRSTMATE_MOVE_BACK_CARD_ID,
      "stay chosen",
    );
    if (!movedFrom) return;
    this.options.settings.setFirstmateMovedFrom(null);
    const currentProviderId = this.currentProviderId();
    const current = currentProviderId ? this.providerNameOf(currentProviderId) : undefined;
    this.options.flagship?.record("move-back-declined", movedFrom.accountId, [
      `the captain chose to stay${current ? ` on ${current}` : ""}`,
    ]);
    this.options.broadcastEvent({
      type: "firstmate_note",
      text: current
        ? m.cardMoveBackDeclinedNote({ provider: current })
        : m.cardMoveBackDeclinedNoteNoCurrent(),
    });
  }

  /**
   * The refused card's "Try again" (W1 S9): the captain's word clears the
   * refusal (S7's clearing), the pause cards go, and the lane drains once -
   * the waiting rows are due now, so that drain is the attempt. A turn that
   * is refused again pauses again; nothing tries on its own. The spent
   * allowance's card offers the same attempt once the captain's recheck
   * read it unchanged.
   */
  tryAgain(arg: string): void {
    const flagship = this.options.flagship;
    if (!flagship) return;
    const attempt = spentAttemptOf(arg);
    const accountId = attempt ?? arg;
    // On a spent allowance, trying again is reading it again; the attempt
    // the card offers once a reading saw no change goes by the provider's
    // answer instead (`Flagship.tryPastSpent`). No provider answers for the
    // person's own budget, so a press kept from before it was spent only reads.
    const pause = flagship.pause(accountId);
    if (pause?.class === "no_headroom") {
      if (attempt === undefined || pause.budget) {
        void this.recheckAllowance({ fromCard: true });
        return;
      }
      this.attemptOffered = undefined;
      flagship.tryPastSpent(accountId);
    } else flagship.tryAgain(accountId);
    if (this.paused?.accountId === accountId) this.paused = undefined;
    this.options.supervisor.cards.hostCards.withdrawFirstmatePauseCards("trying again");
    this.options.inbox.holds.endOutage(FIRSTMATE_RECIPIENT);
    void this.host.drain();
  }

  /**
   * A run-out card's "Keep going on credits" (docs/quota.md): the account's
   * switch goes on, which reads the last snapshot again with it; a seat
   * paused on that spent allowance then serves again and its card goes.
   */
  keepGoingOnCredits(accountId: string): void {
    this.options.keepGoingOnCredits?.(accountId);
    this.options.flagship?.record("keep-going-on-credits", accountId, [
      "the captain chose to keep going on credits",
    ]);
    this.checkSeat();
    void this.host.drain();
  }

  /**
   * The captain's Recheck allowance (the spent-allowance card, Settings'
   * Refresh, command search): one at a time, and a second ask shares the
   * one running. While it runs the card says so and offers no second
   * recheck; then the seat reads its way back - serving again closes the
   * card and the kept messages go, once, through the inbox - and a seat
   * still paused gets its card back with what the reading said.
   */
  recheckAllowance(options: { fromCard?: boolean } = {}): Promise<QuotaSnapshotView | undefined> {
    // The card's own click closed it: the card comes back, saying it checks.
    // A recheck from elsewhere revises a card that is up and raises none.
    if (options.fromCard) this.recheckRaises = true;
    this.recheck ??= this.runRecheck().finally(() => {
      this.recheck = undefined;
    });
    if (options.fromCard) this.showSpentAllowanceCard();
    return this.recheck;
  }

  private recheck: Promise<QuotaSnapshotView | undefined> | undefined;

  /** A recheck is running: the pause card says so. */
  private rechecking = false;

  /** The running recheck came from the card, so its card comes back. */
  private recheckRaises = false;

  /** The account whose card offers one attempt: the captain's recheck saw it still spent. */
  private attemptOffered: string | undefined;

  /** Whether the pause card offers the attempt in place of another recheck. */
  private offersAttempt(accountId: string, pause: SeatPause): boolean {
    return takesAttempt(pause) && !this.rechecking && this.attemptOffered === accountId;
  }

  private async runRecheck(): Promise<QuotaSnapshotView | undefined> {
    this.rechecking = true;
    this.showSpentAllowanceCard();
    try {
      return await this.options.recheckAllowance?.();
    } finally {
      this.rechecking = false;
      this.checkSeat();
      // The captain's own recheck read the allowance spent again: the card
      // offers one attempt, for a sign-in the reading does not see.
      const paused = this.paused;
      if (this.recheckRaises && paused?.class === "no_headroom")
        this.attemptOffered = paused.accountId;
      this.showSpentAllowanceCard();
      this.recheckRaises = false;
      void this.host.drain();
    }
  }

  private showSpentAllowanceCard(): void {
    this.showStandingCard("no_headroom", { reviseOnly: !this.recheckRaises });
  }

  /** The open pause card with today's words, while the seat still pauses for `kind`. */
  private showStandingCard(kind: SeatPause["class"], options: { reviseOnly: boolean }): void {
    const paused = this.paused;
    if (paused?.class !== kind) return;
    const pause = this.options.flagship?.pause(paused.accountId);
    if (pause?.class !== kind) return;
    this.options.supervisor.cards.hostCards.addFirstmatePauseCard(
      this.pauseCard(paused.accountId, pause),
      options,
    );
  }
}
