import { type Card, onStage } from "@shared/cards";
import type { WaitingCounts } from "./host";
import { askOf } from "./phoneGlance";

/**
 * How many open cards wait on the captain, as the host's menu bar item shows
 * them: the stack the phone's widget counts (`glanceOf`), minimized, ended and
 * author-awaited cards left out. A merge is a decision, so it counts with the
 * choices; a card with no buttons is a note.
 */
export function waitingCountsOf(
  cards: readonly Pick<Card, "actions" | "awaiting" | "sentBackAt" | "minimized" | "ended">[],
): WaitingCounts {
  const counts = { decisions: 0, notes: 0 };
  for (const card of cards) {
    if (!onStage(card) || card.minimized || card.ended !== undefined) continue;
    if (askOf(card) === "note") counts.notes += 1;
    else counts.decisions += 1;
  }
  return counts;
}

/** The menu bar item's title: decisions first, then notes, as symbols so it stays narrow beside the notch. */
export function waitingTitle({ decisions, notes }: WaitingCounts): string {
  return `◆ ${decisions}  ✎ ${notes}`;
}
