import type { Card } from "@shared/cards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../app/store";
import { card, DECIDE, resetShell } from "../app/storeTestKit";
import { forgetHeldCards, onNewCards } from "./newCardSignal";

/**
 * Which lists the new-card chime answers (issue #396: "a short sound on
 * every new card"; the captain's answer on cards arriving together: one
 * chime per arrival). Each list the window applies that brings cards it
 * never held on its stage in their lifecycle is one announcement, with the
 * count of those cards; nothing else is.
 */

const focus = vi.hoisted(() => ({
  on: null as string | null,
  taskProjects: new Map<string, string>(),
}));
vi.mock("../app/projectFocus", async (importOriginal) => {
  const { holdsBack } = await import("@shared/projectFocus");
  return {
    ...(await importOriginal<typeof import("../app/projectFocus")>()),
    heldProjectFocus: () => focus.on,
    focusHoldsBack: (held: { taskId?: string }) => holdsBack(held, focus.on, focus.taskProjects),
  };
});

const ready = (id: string, overrides: Partial<Card> = {}) =>
  card({ id, status: "ready", body: id, actions: DECIDE, ...overrides });
const apply = (cards: Card[], from?: "owner" | "window") =>
  useShellStore.getState().applyCards(cards, from);

let heard: number[] = [];
let stop = () => {};
const reset = () => {
  stop();
  resetShell();
  forgetHeldCards();
  focus.on = null;
  focus.taskProjects.clear();
  heard = [];
  stop = onNewCards((count) => heard.push(count));
};
beforeEach(reset);
afterEach(() => {
  stop();
  resetShell();
  forgetHeldCards();
});

describe("the new-card chime's arrivals", () => {
  it("announces each list that brings new cards once, in front or behind, never the first list", () => {
    const a = ready("a");
    apply([a]);
    expect(heard).toEqual([]);
    apply([a, ready("behind")]);
    expect(heard).toEqual([1]);
    // Two cards in one list, one ahead of the shown card: one announcement of two.
    apply([ready("urgent", { priority: 20 }), a, ready("behind"), ready("later")]);
    expect(heard).toEqual([1, 2]);
  });

  it("stays silent for a revision, an answered reply and a card back from aside", () => {
    const a = ready("a");
    const b = ready("b");
    apply([a, b]);
    apply([a, { ...b, body: "b, revised" }]);
    apply([a, { ...b, awaiting: "answer" }]);
    apply([a, b]);
    apply([a, { ...b, minimized: true }]);
    apply([a, b]);
    expect(heard).toEqual([]);
  });

  it("stays silent for a card the window let go before its owner listed it again", () => {
    const a = ready("a");
    const offer = ready("offer");
    apply([a, offer]);
    // Accepting an offer drops its card from the window before the owner's next list.
    apply([a], "window");
    apply([a, offer]);
    expect(heard).toEqual([]);
    apply([a, offer, ready("fresh")]);
    expect(heard).toEqual([1]);
  });

  it("stays silent for a card the project focus holds back, then lets through", () => {
    focus.on = "site";
    focus.taskProjects.set("t-site", "site");
    focus.taskProjects.set("t-app", "app");
    const a = ready("a", { taskId: "t-site" });
    apply([a]);
    const other = ready("other", { taskId: "t-app" });
    apply([a, other]);
    expect(useShellStore.getState().heldBackCardIds).toEqual(["other"]);
    focus.on = null;
    apply([a, other]);
    expect(useShellStore.getState().heldBackCardIds).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("announces a crewmate's card when its close-out brings it to the stage, not when first listed", () => {
    const a = ready("a");
    apply([a]);
    // The core lists a crewmate's new card while it awaits its author's close-out, off the stage.
    apply([a, ready("plan", { author: "crewmate", awaiting: "close-out" })]);
    expect(heard).toEqual([]);
    apply([a, ready("plan", { author: "crewmate" })]);
    expect(heard).toEqual([1]);
  });

  it("announces a card raised again under the same id in a new lifecycle, not its revisions", () => {
    const a = ready("a", { lifecycleId: "a-1" });
    apply([a]);
    apply([a, ready("stall", { lifecycleId: "stall-1" })]);
    expect(heard).toEqual([1]);
    // The card ends, then the host raises it again under its fixed id: a reopen starts a lifecycle.
    apply([a]);
    const again = ready("stall", { lifecycleId: "stall-2" });
    apply([a, again]);
    expect(heard).toEqual([1, 1]);
    apply([a, { ...again, body: "stall, revised" }]);
    expect(heard).toEqual([1, 1]);
  });
});
