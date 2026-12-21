import type { Card } from "@shared/cards";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shownCard, visibleCards } from "./stack";
import { useShellStore } from "./store";
import { card, resetShell } from "./storeTestKit";

const state = () => useShellStore.getState();
const shownId = () => {
  const s = state();
  return shownCard(visibleCards(s.cards, s.heldBackCardIds), s.cardIndex)?.id;
};
beforeEach(resetShell);
afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});

// Plan point 8: each click opens its card before the next switches, so the shell hears only of a card in front.
it("says nothing until a card put aside is back in front, and nothing for one the reread does not hold", async () => {
  const { openNotifiedCard } = await import("./stackActions");
  const first = card({ id: "first", status: "ready" });
  const aside = card({ id: "aside", status: "ready", minimized: true });
  let restore: (() => void) | undefined;
  let listed: Card[] = [first, aside];
  const openedNotified = vi.fn(async () => {});
  const takeNotified = vi.fn(async () => ({ cardId: "aside", delivery: 8 }));
  vi.stubGlobal("window", {
    infinitary: {
      cards: {
        takeNotified,
        openedNotified,
        list: async () => listed,
        minimize: () =>
          new Promise<void>((resolve) => {
            restore = () => {
              listed = [first, card({ id: "aside", status: "ready" })];
              resolve();
            };
          }),
      },
    },
  });
  state().applyCards([first, aside]);
  const opening = openNotifiedCard(useShellStore.getState, useShellStore.subscribe);
  await vi.waitFor(() => expect(restore).toBeDefined());
  expect(openedNotified).not.toHaveBeenCalled();
  restore?.();
  await opening;
  expect(shownId()).toBe("aside");
  expect(openedNotified).toHaveBeenCalledWith(8);

  openedNotified.mockClear();
  takeNotified.mockResolvedValue({ cardId: "gone", delivery: 9 });
  await openNotifiedCard(useShellStore.getState, useShellStore.subscribe);
  expect(openedNotified).not.toHaveBeenCalled();
});
