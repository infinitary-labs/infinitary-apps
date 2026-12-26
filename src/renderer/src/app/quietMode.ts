import type { Card } from "@shared/cards";
import { focusHoldsBack } from "./projectFocus";
import { visibleCards } from "./stack";
import type { ShellState } from "./store";

/**
 * The cards quiet mode alone keeps waiting in their tasks: held back, on the
 * stage but for the hold, and in the projects the focus shows
 * (docs/quiet-mode.md, "The count").
 */
export function quietWaitingCards(
  s: Pick<ShellState, "cards" | "heldBackCardIds"> & Partial<Pick<ShellState, "quietMode">>,
): Card[] {
  if (!s.quietMode) return [];
  return visibleCards(s.cards).filter(
    (card) => s.heldBackCardIds.includes(card.id) && !focusHoldsBack(card),
  );
}
