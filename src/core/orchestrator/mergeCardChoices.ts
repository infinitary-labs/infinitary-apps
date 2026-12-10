import { randomUUID } from "node:crypto";
import { type Card, type CardAction, mergeEffectOf } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { cardWordsMark, englishOf, said, saidMark } from "@shared/i18n/said";
import { mergeCardEffect, readMergeCardOp } from "@shared/mergeCardOps";
import { heldMerges, mergeActionsOf } from "@shared/mergeHeld";
import { CardChoiceUnavailableError } from "./cardChoiceUnavailable";
import { gestureSchema } from "./cardSubmissionValue";
import type { CrewCore } from "./crewCore";
import { deferMergeUntilCurrent, deferredMerge } from "./deferredMerge";
import { discardBinding, discardTarget } from "./discardConfirmation";
import type { MergeCardActions } from "./mergeCardActions";
import { holdsMerge } from "./settleCardFacts";

const CONFIRMATION = "card-host-merge-discard-";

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
  /** The merge card whose Discard a confirmation is running, so it settles. */
  private confirming: string | undefined;
  /**
   * What the field held at a merge card's Discard press, by its confirmation
   * card: Confirm discards with it, so words typed beside Discard reach their
   * reader once (INF-9547), and Cancel leaves them in the field unsent.
   */
  private readonly fields = new Map<string, unknown>();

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
        !target ||
        !original ||
        !current ||
        original.offerId !== current.offerId ||
        original.lifecycleId !== current.lifecycleId ||
        discardBinding(original, target.action, this.core.options.tasks) !== op.binding
      ) {
        this.fields.delete(card.id);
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
      this.confirming !== card.id &&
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

  /** Cancel shows the merge card again; Confirm runs its Discard with the field it was pressed with. */
  answer<T>(
    confirmation: Card,
    answer: DiscardAnswer,
    act: (cardId: string, actionId: string, value: unknown) => T,
  ): T | Record<string, never> {
    const field = this.fields.get(confirmation.id);
    this.fields.delete(confirmation.id);
    if (answer.cancel) {
      this.core.cards.showOpenCard(answer.card);
      return {};
    }
    this.confirming = answer.card;
    try {
      return act(answer.card, answer.action, field);
    } finally {
      this.confirming = undefined;
    }
  }

  private askConfirmation(card: Card, actionId: string, value: unknown): void {
    for (const id of this.fields.keys()) if (!this.core.cards.get(id)) this.fields.delete(id);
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
    if (existing) {
      this.fields.set(existing.id, value);
      this.core.cards.showOpenCard(existing.id);
      return;
    }
    const id = `${CONFIRMATION}${randomUUID()}`;
    this.fields.set(id, value);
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
