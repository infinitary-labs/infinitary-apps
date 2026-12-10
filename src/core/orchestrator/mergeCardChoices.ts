import { randomUUID } from "node:crypto";
import { type Card, type CardAction, mergeEffectOf } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { cardWordsMark, englishOf, said, saidMark } from "@shared/i18n/said";
import { mergeCardEffect, readMergeCardOp } from "@shared/mergeCardOps";
import { heldMerges, mergeActionsOf } from "@shared/mergeHeld";
import type { FileReferenceComputer } from "../attachments";
import { CardChoiceUnavailableError } from "./cardChoiceUnavailable";
import { gestureSchema } from "./cardSubmissionValue";
import type { CrewCore } from "./crewCore";
import { deferMergeUntilCurrent, deferredMerge } from "./deferredMerge";
import { discardBinding, discardTarget } from "./discardConfirmation";
import type { MergeCardActions } from "./mergeCardActions";
import { holdsMerge } from "./settleCardFacts";

const CONFIRMATION = "card-host-merge-discard-";

/** What a merge card's Discard was pressed with, and the computer it came from. */
type DiscardPress = { value: unknown; source: FileReferenceComputer | undefined };

/** A confirmation's admitted press: the merge card and Discard it answers. */
export type DiscardAnswer = { card: string; action: string; cancel: boolean };

/** What a merge card's host-owned choice decides before an ordinary choice runs. */
export type MergeCardChoice =
  | { kind: "kept-open"; result: { staysOpen: true; refusal: string } }
  | { kind: "confirmation"; answer: DiscardAnswer }
  | undefined;

/**
 * The merge card's host-owned choices (issue #467): Show when up to date in
 * place of a Merge behind its change, and the fresh confirmation a merge
 * card's Discard asks for before its settle runs. `CardActions` composes it.
 */
export class MergeCardChoices {
  /** The Discard press a confirmation is running, so it settles as pressed. */
  private confirming: { card: string; press: DiscardPress } | undefined;
  /**
   * The Discard press, by its confirmation card: Confirm discards with what
   * the field held, so words typed beside Discard reach their reader once
   * (INF-9547), its files kept as from the computer that sent them; Cancel
   * leaves them in the field unsent. It lives in memory only, so a
   * confirmation restored after a restart, whose press is gone, is retired
   * rather than discarding without them.
   */
  private readonly presses = new Map<string, DiscardPress>();

  constructor(
    private readonly core: CrewCore,
    private readonly merges: MergeCardActions,
  ) {}

  /** A press on a card no longer shown: a confirmation's says it changed. */
  missing(cardId: string): Record<string, never> {
    if (cardId.startsWith(CONFIRMATION)) throw new CardChoiceUnavailableError("action-changed");
    return {};
  }

  admit(
    card: Card,
    chosen: CardAction,
    actionId: string,
    source: "chrome" | "frame",
    value: unknown,
    submission: unknown,
    associated: Parameters<MergeCardActions["mergeBehind"]>[1],
  ): MergeCardChoice {
    for (const id of this.presses.keys()) if (!this.core.cards.get(id)) this.presses.delete(id);
    const op = readMergeCardOp(chosen.effect);
    if (op?.kind === "defer") {
      if (
        source !== "chrome" ||
        staleGesture(card, submission) ||
        !heldMerges(card.body) ||
        !holdsMerge(this.merges.mergeBehind(card, associated))
      )
        throw new CardChoiceUnavailableError("action-changed");
      deferMergeUntilCurrent(card, this.core.options.tasks, () =>
        this.core.cards.setMinimized(card.id, true),
      );
      return { kind: "kept-open", result: { staysOpen: true, refusal: m.mergeShowWhenCurrent() } };
    }
    if (op?.kind === "confirm" || op?.kind === "cancel") {
      if (source !== "chrome" || card.author !== "host" || !card.id.startsWith(CONFIRMATION))
        throw new CardChoiceUnavailableError("undeclared");
      if (staleGesture(card, submission)) throw new CardChoiceUnavailableError("action-changed");
      const target = discardTarget(op.binding);
      const original = target && this.core.cards.shown(target.card);
      const current = target && this.core.cards.get(target.card);
      if (
        !this.presses.has(card.id) ||
        !target ||
        !original ||
        !current ||
        original.offerId !== current.offerId ||
        original.lifecycleId !== current.lifecycleId ||
        discardBinding(original, target.action, this.core.options.tasks) !== op.binding
      ) {
        this.presses.delete(card.id);
        this.core.cards.takeDown(card.id, "superseded");
        if (current && !deferredMerge(current, this.core.options.tasks))
          this.core.cards.showOpenCard(current.id);
        throw new CardChoiceUnavailableError("action-changed");
      }
      return { kind: "confirmation", answer: { ...target, cancel: op.kind === "cancel" } };
    }
    if (
      source === "chrome" &&
      chosen.effect?.kind === "settle" &&
      chosen.effect.mode === "discard" &&
      this.confirming?.card !== card.id &&
      mergeActionsOf(card).some((action) => {
        const merge = mergeEffectOf(action);
        return merge?.after === "close" && !merge.review;
      })
    ) {
      if (staleGesture(card, submission)) throw new CardChoiceUnavailableError("action-changed");
      this.askConfirmation(card, actionId, value);
      return { kind: "kept-open", result: { staysOpen: true, refusal: m.mergeDiscardTitle() } };
    }
    return undefined;
  }

  /** Cancel shows the merge card again; Confirm runs its Discard as it was pressed. */
  answer<T>(
    confirmation: Card,
    answer: DiscardAnswer,
    act: (cardId: string, actionId: string, value: unknown) => T,
  ): T | Record<string, never> {
    const press = this.presses.get(confirmation.id);
    this.presses.delete(confirmation.id);
    if (answer.cancel || !press) {
      this.core.cards.showOpenCard(answer.card);
      return {};
    }
    this.confirming = { card: answer.card, press };
    try {
      return act(answer.card, answer.action, press.value);
    } finally {
      this.confirming = undefined;
    }
  }

  /** The computer a confirmed Discard's files came from: the one its first press came from. */
  pressedFrom(cardId: string): { source: FileReferenceComputer | undefined } | undefined {
    return this.confirming?.card === cardId ? { source: this.confirming.press.source } : undefined;
  }

  private askConfirmation(card: Card, actionId: string, value: unknown): void {
    const press = { value, source: this.core.options.captainPlaces?.sourceComputer?.() };
    if (card.taskId && !this.core.options.tasks.get(card.taskId)?.delivery?.discardChangeToken)
      this.core.options.tasks.delivery.recordChangeEvidence(card.taskId, {
        discardChangeToken: randomUUID(),
      });
    const binding = discardBinding(card, actionId, this.core.options.tasks);
    if (!binding || !card.taskId) throw new CardChoiceUnavailableError("action-changed");
    const existing = this.core.cards.snapshot().find(
      (entry) =>
        entry.author === "host" &&
        entry.actions.some((action) => {
          const op = readMergeCardOp(action.effect);
          return op?.kind === "confirm" && op.binding === binding;
        }),
    );
    // A repeated press reuses a live attempt; a confirmation restored after a
    // restart has lost its press and retires, so every attempt is fresh.
    if (existing && this.presses.has(existing.id)) {
      this.presses.set(existing.id, press);
      this.core.cards.showOpenCard(existing.id);
      return;
    }
    if (existing) this.core.cards.takeDown(existing.id, "superseded");
    const id = `${CONFIRMATION}${randomUUID()}`;
    this.presses.set(id, press);
    const title = said("mergeDiscardTitle");
    const body = said("mergeDiscardBody");
    const recovery = said("mergeDiscardRecovery");
    const confirm = said("mergeDiscardConfirm");
    const cancel = said("mergeDiscardCancel");
    this.core.cards.put({
      id,
      taskId: card.taskId,
      author: "host",
      priority: 40,
      title: englishOf(title),
      meta: "",
      body: `<p>${saidMark(body)}</p><p>${saidMark(recovery)}</p>${cardWordsMark([title, confirm, cancel])}`,
      status: "ready",
      createdAt: this.core.now(),
      actions: [
        {
          id: "confirm-discard",
          label: englishOf(confirm),
          variant: "danger",
          danger: true,
          effect: mergeCardEffect({ kind: "confirm", binding }),
        },
        {
          id: "cancel-discard",
          label: englishOf(cancel),
          variant: "primary",
          default: true,
          effect: mergeCardEffect({ kind: "cancel", binding }),
        },
      ],
    });
    this.core.cards.showOpenCard(id);
  }
}

/** A press from a drawing of another offer, or one remounted since it drew. */
function staleGesture(card: Card, submission: unknown): boolean {
  if (submission === undefined) return false;
  const gesture = gestureSchema.safeParse(submission);
  return (
    !gesture.success ||
    Boolean(gesture.data.remounted) ||
    gesture.data.offerId !== card.offerId ||
    gesture.data.lifecycleId !== card.lifecycleId
  );
}
