import type { Card } from "@shared/cards";
import { questionAnswers } from "@shared/cards";
import { isPreparing } from "../attachments/intake";
import { ownAnswer } from "./draftSync";
import type { ShellState } from "./store";

type NoteFacts = Pick<Card, "actions" | "awaiting" | "ended" | "noteDone" | "sentBackAt">;

/**
 * Whether Got it on every note may press this card's button (issue #3258): a
 * live note whose one button is Got it, with its author owing no answer. The
 * button's saved words tell Got it from Done, since a saved answer another
 * card keeps open also closes no task (`heldAnswerDone`), and so does an
 * ended card's Close. A button that carries no such words, from a core older
 * than them, is left alone.
 */
export function gotItAloneAnswers(card: NoteFacts): boolean {
  return (
    card.actions.length === 0 &&
    card.ended === undefined &&
    card.awaiting === undefined &&
    card.sentBackAt === undefined &&
    card.noteDone?.closesTask === false &&
    card.noteDone.said?.label.m === "cardGotIt"
  );
}

/** The parts of the shell that hold what is unsent; a caller that reads fewer leaves the rest out. */
export type UnsentState = Partial<
  Pick<
    ShellState,
    | "annotationPick"
    | "cardAnswers"
    | "pendingCardActions"
    | "replyDrafts"
    | "replyFiles"
    | "replyImages"
    | "replyNotes"
    | "replyPastes"
    | "sendingReplies"
  >
>;

/** Whether this window holds something for the card that its author has not received, or a press still on its way. */
export function unsentInCard(s: UnsentState, cardId: string): boolean {
  const reading = s.cardAnswers?.[cardId];
  return (
    (s.replyDrafts?.[cardId] ?? "").trim().length > 0 ||
    [s.replyNotes, s.replyPastes, s.replyFiles, s.replyImages].some(
      (held) => (held?.[cardId]?.length ?? 0) > 0,
    ) ||
    s.annotationPick?.cardId === cardId ||
    // Another window's picks join `answers` while `picked` waits for the body to draw them.
    (reading !== undefined &&
      (reading.picked > 0 || questionAnswers(reading.answers).some(ownAnswer))) ||
    s.sendingReplies?.[cardId] !== undefined ||
    s.pendingCardActions?.[cardId] !== undefined ||
    isPreparing(cardId)
  );
}
