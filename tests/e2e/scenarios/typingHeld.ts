import type { Scenario } from "../mockProvider";

/**
 * First mate cards each raised on its own ask and held until the journey
 * lets it go (`releaseThreadAnswer`), so a journey can set the window up -
 * words typed in the message box or a card's reply - before a card arrives,
 * and read the arrival as an order, not a race (tests/e2e/typing-hold.spec.ts).
 */
export const HELD_CARDS = {
  tide: {
    ask: "raise the tide card when I say",
    id: "tide-card",
    title: "The tide turns at six",
    holdsPlace: false,
  },
  berth: {
    ask: "raise the berth card when I say",
    id: "berth-card",
    title: "Which berth for the night",
    holdsPlace: false,
  },
  pilot: {
    ask: "raise the pilot's question when I say",
    id: "pilot-card",
    title: "The pilot asks for a boarding time",
    holdsPlace: true,
  },
  lock: {
    ask: "raise the lock keeper's question when I say",
    id: "lock-card",
    title: "The lock keeper asks which gate to open",
    holdsPlace: true,
  },
} as const;

export const typingHeld: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    const card = Object.values(HELD_CARDS).find(({ ask }) => latestUserTail.includes(ask));
    if (!card) return undefined;
    return {
      threadHeld: [
        {
          name: "emit_card",
          args: {
            id: card.id,
            title: card.title,
            body: `<p>${card.title}: the crew can answer when they are ready.</p>`,
            ...(card.holdsPlace ? { holds_place: true } : {}),
            actions: [
              { id: "now", label: "Answer now", default: true },
              { id: "later", label: "Later" },
            ],
          },
        },
      ],
    };
  };
