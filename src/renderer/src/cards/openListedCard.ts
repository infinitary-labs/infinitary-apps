import type { PanelTaskCard } from "@shared/personal/contracts";
import { useShellStore } from "../app/store";

/**
 * Opens one card a task's own record lists (`TaskDetail.cards`), as its Cards
 * row does: an open card - a put-aside one restored first - is brought forward
 * where it is (`focusCard`); a closed one comes forward through the shared
 * show-card door as the read-only past card. Only a card that list names, so
 * a caller can never ask for one of another task. Nothing is written.
 * Answers whether the card came forward. It takes the rows as a panel reads
 * them (`PanelTaskCard`), so the record's own `TaskCardRow` must stay one.
 */
export async function openListedCard(
  cards: readonly PanelTaskCard[],
  cardId: string,
  since?: number,
): Promise<boolean> {
  const listed = cards.find((card) => card.id === cardId);
  if (!listed) return false;
  if (listed.state === "open") return useShellStore.getState().focusCard(cardId, since);
  return window.infinitary.cards.showPast(cardId).then(
    () => true,
    () => false,
  );
}
