import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import type { HomeRead } from "../browserFreshHome";

/** What the card-answering test's story reads back, the card on top first. */
type Input = { titles: [string, string] };

const idOf = (index: number) => `card-answering-${index + 1}`;

/** Each card's thread, read when the stage shows or prepares it. */
export const asked: HomeRead[] = [
  ["inf:cards:thread", [idOf(0)]],
  ["inf:cards:thread", [idOf(1)]],
];

/** Two of the first mate's decisions, neither replied under yet. */
export default function seed(userDataDir: string, { titles }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    for (const [index, title] of titles.entries())
      cards.upsert({
        id: idOf(index),
        author: "firstmate",
        meta: "firstmate",
        priority: 30,
        title,
        body: "<p>Both ways fit the plan. The first takes a day longer.</p>",
        status: "ready",
        createdAt: 1000 + index,
        actions: [
          { id: "later", label: "Decide later", variant: "secondary" },
          { id: "go", label: "Use the first", variant: "primary", default: true },
        ],
      });
  } finally {
    db.close();
  }
}
