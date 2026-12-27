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

// Plan point 8: each click ends before the next switches: the shell hears once the card is in front, or once the window knows it cannot bring it, a failed read included.
it("says nothing until a card put aside is back in front, and at once for one the reread does not hold", async () => {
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
  const opening = openNotifiedCard(useShellStore.getState);
  await vi.waitFor(() => expect(restore).toBeDefined());
  expect(openedNotified).not.toHaveBeenCalled();
  restore?.();
  await opening;
  expect(shownId()).toBe("aside");
  expect(openedNotified).toHaveBeenCalledWith(8);

  openedNotified.mockClear();
  takeNotified.mockResolvedValue({ cardId: "gone", delivery: 9 });
  await openNotifiedCard(useShellStore.getState);
  // A card the reread does not hold ends its click's turn at once (review of the glance change, item 1).
  expect(openedNotified).toHaveBeenCalledWith(9);
});

// Plan point 8: the newest click's card stays in front, however late an older click's read or restore ends.
it.each(["minimize", "list"] as const)(
  "moves nothing when an old %s ends after a newer click",
  async (slow) => {
    const { openNotifiedCard } = await import("./stackActions");
    const first = card({ id: "first", status: "ready" });
    const second = card({ id: "second", status: "ready" });
    const aside = card({
      id: "aside",
      status: "ready",
      ...(slow === "minimize" ? { minimized: true as const } : {}),
    });
    let finish: (() => void) | undefined;
    let listed: Card[] = slow === "minimize" ? [first, second, aside] : [first, second];
    const later = (then: () => void) =>
      new Promise<void>((resolve) => {
        finish = () => {
          then();
          resolve();
        };
      });
    const openedNotified = vi.fn(async () => {});
    const takeNotified = vi.fn(async () => ({ cardId: "aside", delivery: 8 }));
    const minimize = vi.fn(() =>
      later(() => {
        listed = [first, second, card({ id: "aside", status: "ready" })];
      }),
    );
    vi.stubGlobal("window", {
      infinitary: {
        cards: {
          takeNotified,
          openedNotified,
          list: async () => {
            if (slow === "list" && !finish) await later(() => {});
            return listed;
          },
          minimize,
        },
      },
    });
    state().applyCards(listed);
    const old = openNotifiedCard(useShellStore.getState);
    await vi.waitFor(() => expect(finish).toBeDefined());
    takeNotified.mockResolvedValue({ cardId: "second", delivery: 9 });
    await openNotifiedCard(useShellStore.getState);
    expect(shownId()).toBe("second");
    // The late read finds the card put aside: the old click may not ask for it back.
    if (slow === "list")
      listed = [first, second, card({ id: "aside", status: "ready", minimized: true })];
    finish?.();
    await old;
    expect(shownId()).toBe("second");
    expect(openedNotified).toHaveBeenCalledTimes(1);
    expect(openedNotified).toHaveBeenCalledWith(9);
    expect(minimize).toHaveBeenCalledTimes(slow === "minimize" ? 1 : 0);
  },
);

it("leaves a card aside that was put there while its click was being checked, and ends the click", async () => {
  const { openNotifiedCard } = await import("./stackActions");
  const first = card({ id: "first", status: "ready" });
  const asked = card({ id: "asked", status: "ready" });
  const openedNotified = vi.fn(async () => {});
  const minimize = vi.fn(async () => {});
  let takes = 0;
  vi.stubGlobal("window", {
    infinitary: {
      cards: {
        takeNotified: async () => {
          takes += 1;
          if (takes > 1)
            state().applyCards([first, card({ id: "asked", status: "ready", minimized: true })]);
          return { cardId: "asked", delivery: 8 };
        },
        openedNotified,
        minimize,
        list: async () => [first, asked],
      },
    },
  });
  state().applyCards([first, asked]);
  await openNotifiedCard(useShellStore.getState);
  expect(minimize).not.toHaveBeenCalled();
  expect(shownId()).toBe("first");
  // The window cannot open this card, so it ends the click's turn instead of leaving the next click waiting.
  expect(openedNotified).toHaveBeenCalledWith(8);
});

it("ends the click when the restore is refused", async () => {
  const { openNotifiedCard } = await import("./stackActions");
  const first = card({ id: "first", status: "ready" });
  const aside = card({ id: "aside", status: "ready", minimized: true });
  const openedNotified = vi.fn(async () => {});
  vi.stubGlobal("window", {
    infinitary: {
      cards: {
        takeNotified: async () => ({ cardId: "aside", delivery: 8 }),
        openedNotified,
        minimize: async () => {
          throw new Error("this card could not be brought back");
        },
      },
    },
  });
  state().applyCards([first, aside]);
  await openNotifiedCard(useShellStore.getState);
  expect(shownId()).toBe("first");
  // The window cannot open this card, so it ends the click's turn instead of leaving the next click waiting.
  expect(openedNotified).toHaveBeenCalledWith(8);
});

// Review of the glance change, item 1: a read that fails is a failure the window knows, so the click's turn ends.
it("ends the click when the cards cannot be read again", async () => {
  const { openNotifiedCard } = await import("./stackActions");
  const first = card({ id: "first", status: "ready" });
  const openedNotified = vi.fn(async () => {});
  vi.stubGlobal("window", {
    infinitary: {
      cards: {
        takeNotified: async () => ({ cardId: "gone", delivery: 12 }),
        openedNotified,
        list: async () => {
          throw new Error("the first mate did not answer");
        },
      },
    },
  });
  state().applyCards([first]);
  await openNotifiedCard(useShellStore.getState);
  expect(openedNotified).toHaveBeenCalledWith(12);
});
