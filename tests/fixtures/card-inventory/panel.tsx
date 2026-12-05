import type { PanelCardInventoryEntry, PanelProps } from "@infinitary/contracts";
import { useEffect, useState } from "react";

export default function Panel({ reads, point }: PanelProps) {
  const [cards, setCards] = useState<PanelCardInventoryEntry[] | null>(null);
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => reads.subscribe("cards.inventory", setCards, () => setCards(null)), [reads]);
  return (
    <div>
      {cards === null
        ? "Cards unavailable"
        : cards.map((card) => (
            <button
              type="button"
              key={card.id}
              data-card-id={card.id}
              data-viewed={String(card.viewed)}
              data-result={result}
              onClick={() =>
                void point.showCard(card.id).then((opened) => setResult(String(opened)))
              }
            >
              {card.title}
            </button>
          ))}
    </div>
  );
}
