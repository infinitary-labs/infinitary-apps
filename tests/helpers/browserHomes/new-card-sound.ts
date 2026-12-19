import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

/** How many notes the home holds, the most the browser test hands over. */
const NOTES = 12;

type Input = { titles: string[] };

/** Each card's thread, read when it shows or is prepared. */
export const asked: HomeRead[] = Array.from({ length: NOTES }, (_, n) => [
  "inf:cards:thread",
  [`new-card-${n}`],
]);

/**
 * The first mate's notes, as its turn writes them, oldest first: the window
 * opens holding the first, and the test hands the rest over as they would
 * arrive, a few at a time.
 */
export default function seed(userDataDir: string, { titles }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    if (titles.length > NOTES) throw new Error(`The home holds at most ${NOTES} notes`);
    for (const [n, title] of titles.entries())
      cards.upsert({
        id: `new-card-${n}`,
        author: "firstmate",
        meta: "firstmate",
        priority: 10,
        title,
        body: "<p>The nightly build passed on every platform.</p>",
        status: "ready",
        createdAt: Date.now() + n,
        actions: [],
      });
  } finally {
    db.close();
  }
}
