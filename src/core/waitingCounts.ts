import { type Card, cardPresentation, onStage } from "@shared/cards";

export type WaitingCounts = {
  decisions: number;
  notes: number;
  attention: number;
  oldestDecision?: number;
  oldestNote?: number;
};

/** Only aggregate facts cross into the small window over other apps, never a card's words. */
export function waitingCountsOf(
  cards: readonly Pick<
    Card,
    "author" | "actions" | "awaiting" | "sentBackAt" | "minimized" | "ended" | "createdAt"
  >[],
): WaitingCounts {
  const counts: WaitingCounts = { decisions: 0, notes: 0, attention: 0 };
  for (const card of cards) {
    if (!onStage(card) || card.minimized || card.ended !== undefined) continue;
    const kind = cardPresentation(card);
    if (kind === "decision" || card.actions.some((action) => action.effect?.kind === "merge")) {
      counts.decisions++;
      counts.oldestDecision = Math.min(counts.oldestDecision ?? Infinity, card.createdAt);
    } else if (kind === "note") {
      counts.notes++;
      counts.oldestNote = Math.min(counts.oldestNote ?? Infinity, card.createdAt);
    } else counts.attention++;
  }
  return counts;
}

/** The menu bar item's title: decisions first, then notes, as symbols so it stays narrow. */
export function waitingTitle({ decisions, notes, attention }: WaitingCounts): string {
  if (!decisions && !notes && attention) return "●";
  return `${attention ? "●  " : ""}◆ ${decisions}  ✎ ${notes}`;
}
