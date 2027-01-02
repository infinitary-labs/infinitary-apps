import { questionAnswers } from "@shared/cards";
import { isPreparing } from "../attachments/intake";
import { ownAnswer } from "./draftSync";
import type { ShellState } from "./store";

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
