import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusCardReadingAgain } from "./cardsReadAgain";
import { shownCard, visibleCards } from "./stack";
import { useShellStore } from "./store";
import { card, resetShell } from "./storeTestKit";

describe("focusing a card this window may not hold yet", () => {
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

  it("reads the cards again and brings the card forward when the read now holds it", async () => {
    const first = card({ id: "first", status: "ready" });
    const asked = card({ id: "asked", status: "ready" });
    const list = vi.fn(async () => [first, asked]);
    vi.stubGlobal("window", { infinitary: { cards: { list } } });
    state().applyCards([first]);
    expect(await focusCardReadingAgain(useShellStore.getState, "asked")).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(shownId()).toBe("asked");
  });

  it("answers false, once read, when the card is still not held", async () => {
    const first = card({ id: "first", status: "ready" });
    const list = vi.fn(async () => [first]);
    vi.stubGlobal("window", { infinitary: { cards: { list } } });
    state().applyCards([first]);
    expect(await focusCardReadingAgain(useShellStore.getState, "asked")).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
    expect(shownId()).toBe("first");
  });

  it("answers false, not a crash, when the read fails", async () => {
    const first = card({ id: "first", status: "ready" });
    vi.stubGlobal("window", {
      infinitary: { cards: { list: async () => Promise.reject(new Error("offline")) } },
    });
    state().applyCards([first]);
    expect(await focusCardReadingAgain(useShellStore.getState, "asked")).toBe(false);
  });

  it("does not read at all when the card is already held", async () => {
    const first = card({ id: "first", status: "ready" });
    const list = vi.fn(async () => [first]);
    vi.stubGlobal("window", { infinitary: { cards: { list } } });
    state().applyCards([first]);
    expect(await focusCardReadingAgain(useShellStore.getState, "first")).toBe(true);
    expect(list).not.toHaveBeenCalled();
  });
});
