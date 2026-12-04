import type { CardAction } from "@shared/cards";
import { decidedCardWidth } from "../../../src/core/pi/cardWidth";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

type Decision = { id: string; title: string; body: string; actions: CardAction[] };

/** Each card's thread, which the window reads when the card shows. */
export const asked: HomeRead[] = [
  ["inf:cards:thread", ["footer-words-sign-in"]],
  ["inf:cards:thread", ["footer-words-plan"]],
  ["inf:cards:thread", ["footer-words-update"]],
  ["inf:cards:thread", ["footer-words-test"]],
  ["inf:cards:thread", ["footer-words-installer"]],
  ["inf:cards:thread", ["footer-words-signing"]],
];

/**
 * First mate decisions as the first mate emits them, each as wide as the
 * host decides for its body.
 */
export default function seed(userDataDir: string, { cards }: { cards: Decision[] }): void {
  const db = openDatabase(userDataDir);
  try {
    const store = new CardStore(db);
    for (const [index, card] of cards.entries()) {
      const width = decidedCardWidth({ body: card.body });
      store.upsert({
        ...card,
        author: "firstmate",
        priority: 50 - index,
        meta: "firstmate",
        status: "ready",
        createdAt: Date.now() + index,
        ...(width ? { width } : {}),
      });
    }
  } finally {
    db.close();
  }
}
