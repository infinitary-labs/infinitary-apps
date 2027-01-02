import type { Card } from "@shared/cards";
import { afterEach, expect, it, vi } from "vitest";
import { shownEntry, stackOf } from "../app/stack";
import { useShellStore } from "../app/store";
import { card, DECIDE, resetShell, settle } from "../app/storeTestKit";
import { startOverlayStore } from "./overlayStart";

// The project focus reads the task board, which this page's mark never shows.
vi.mock("../app/projectFocus", async (original) => {
  const real = await original<typeof import("../app/projectFocus")>();
  return { ...real, projectFocus: { ...real.projectFocus, subscribe: () => () => {} } };
});

/**
 * Whether the person types, as `typingHold.ts` reads it from the page's
 * focus and input events, which a unit test has no page for: the page hears
 * typing only once it started the typing hold, whose release is kept here
 * to call as the hold's own check does once typing stops. The real reading
 * is the browser test's (tests/browser/typing-hold.test.ts).
 */
const typing = vi.hoisted(() => ({
  now: false,
  release: undefined as (() => void) | undefined,
}));
vi.mock("../app/typingHold", async (original) => ({
  ...(await original<typeof import("../app/typingHold")>()),
  typingInWindow: () => typing.release !== undefined && typing.now,
  followTypingHold: (_held: () => boolean, release: () => void) => {
    typing.release = release;
    return () => {};
  },
  watchTypingHold: () => {},
}));

afterEach(() => {
  typing.now = false;
  typing.release = undefined;
  vi.unstubAllGlobals();
  resetShell();
});

// INF-17886, the captain's "why you stayed idle after my last message?": no
// page may assume the first mate rests, the card overlay's included.
it("shows the first mate working when the overlay opens during its turn", async () => {
  const quiet = () => () => {};
  vi.stubGlobal("window", {
    infinitary: {
      app: { onPresence: quiet, presence: async () => ({ away: false, watched: false }) },
      devices: { onThisMac: quiet, thisMac: async () => ({ role: "home", left: null }) },
      changes: { follow: quiet },
      cards: { onCards: quiet, onThread: quiet, list: async () => [] },
      events: { on: quiet },
      conversation: {
        state: async () => ({ busy: true }),
        lastTurn: async () => null,
        onTurn: quiet,
      },
    },
  });

  await startOverlayStore();
  await settle();

  expect(useShellStore.getState().firstmateBusy).toBe(true);
});

// The maintainers' review of the typing hold's pull request: the card
// overlay has the first mate's message box too, so a card arriving while the
// person types there waits as it does in the window (docs/typing-hold.md).
it("holds a card arriving while the person types in the overlay's message box, and shows it once typing stops", async () => {
  const quiet = () => () => {};
  let push: (cards: Card[]) => void = () => {};
  vi.stubGlobal("window", {
    infinitary: {
      app: { onPresence: quiet, presence: async () => ({ away: false, watched: false }) },
      devices: { onThisMac: quiet, thisMac: async () => ({ role: "home", left: null }) },
      changes: { follow: quiet },
      cards: {
        onCards: (listener: (cards: Card[]) => void) => {
          push = listener;
          return () => {};
        },
        onThread: quiet,
        list: async () => [],
      },
      events: { on: quiet },
      conversation: {
        state: async () => ({ busy: false }),
        lastTurn: async () => null,
        onTurn: quiet,
      },
    },
  });
  await startOverlayStore();
  await settle();

  typing.now = true;
  push([card({ id: "arrival", status: "ready", actions: DECIDE, body: "arrival" })]);
  expect(stackOf(useShellStore.getState())).toEqual([]);

  typing.now = false;
  typing.release?.();
  expect(shownEntry(useShellStore.getState())?.id).toBe("arrival");
});
