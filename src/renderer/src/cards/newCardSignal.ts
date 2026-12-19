// Side channel from the card stack to the new-card chime
// (docs/new-card-sound.md), as emoteSignal.ts is to the character: the store
// announces arrivals here, and only the main window listens, so the card
// overlay, which reads the same cards, never plays the chime a second time.

import { type Card, onStage } from "@shared/cards";

const listeners = new Set<(count: number) => void>();
/**
 * Every card the window has held on its stage since it opened, in any state,
 * by id and lifecycle: a shown card not among them is new. Kept past a card's
 * leaving, since a card the window dropped before its owner did, as accepting
 * an offer does, can come back on the owner's next list in the same
 * lifecycle, and it is not new. A card raised again under the same id starts
 * a new lifecycle, so it is new. A card listed while it awaits its author's
 * close-out is off the stage and not held yet, so its release is new.
 */
const held = new Set<string>();

type HeldCard = Pick<Card, "id" | "lifecycleId">;

/** A card's place in `held`: its id alone where no capture stamped a lifecycle. */
const heldKey = (card: HeldCard): string => `${card.id}\u0000${card.lifecycleId ?? ""}`;

/** Hears each list that brought cards the window never held before. Returns the unsubscribe. */
export function onNewCards(listener: (count: number) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The stack applied a list: `shown` are the cards on its stack, none for the
 * first list the window reads, and `cards` every card it holds now, in any
 * state. A shown card the window never held on its stage is new; a card
 * revised, answered, back from aside or let through by the project focus was
 * held already.
 */
export function announceNewCards(
  shown: readonly HeldCard[],
  cards: readonly Pick<Card, "id" | "lifecycleId" | "awaiting" | "sentBackAt">[],
): void {
  const fresh = shown.filter((card) => !held.has(heldKey(card))).length;
  for (const card of cards) if (onStage(card)) held.add(heldKey(card));
  if (fresh === 0) return;
  for (const listener of listeners) listener(fresh);
}

/** Forgets every card held, as a newly opened window has none: for tests of a fresh window. */
export function forgetHeldCards(): void {
  held.clear();
}
