import type { ShellGet } from "./store";

/**
 * Reads the cards again and applies them, unless a push replaced the stack
 * while the read was out: that push is newer. `settled` runs in the same
 * callback, so what it sets lands in the same render as the cards.
 */
export function readCardsAgain(get: ShellGet, settled?: () => void): Promise<void> {
  const stackAtRead = get().cards;
  return window.infinitary.cards.list().then((cards) => {
    if (get().cards === stackAtRead) get().applyCards(cards);
    settled?.();
  });
}

/**
 * Brings a card to the front, reading the cards again once when this window
 * does not hold it yet. Whether the card is in front afterward.
 */
export async function focusCardReadingAgain(get: ShellGet, cardId: string): Promise<boolean> {
  if (get().focusCard(cardId)) return true;
  await readCardsAgain(get).catch(() => {});
  return get().focusCard(cardId);
}
