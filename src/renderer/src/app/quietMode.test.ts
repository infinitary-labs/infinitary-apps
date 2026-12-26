// The store first: the project focus stand-in below reads the real module,
// whose imports reach the store, and a store loaded later would take that
// real module rather than the stand-in.
import "./store";
import type { Card } from "@shared/cards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeCharacterNotice } from "../character/emoteSignal";
import { quietWaitingCards } from "./quietMode";
import { shownEntry, stackOf } from "./stack";
import { useShellStore } from "./store";
import { card, DECIDE, resetShell } from "./storeTestKit";

/** The window's project focus, as the stack reads it; nothing is focused unless a test focuses it. */
const focus = vi.hoisted(() => ({
  on: null as string | null,
  taskProjects: new Map<string, string>(),
}));
vi.mock("./projectFocus", async (importOriginal) => {
  const { holdsBack } = await import("@shared/projectFocus");
  return {
    ...(await importOriginal<typeof import("./projectFocus")>()),
    heldProjectFocus: () => focus.on,
    focusHoldsBack: (card: { taskId?: string }) => holdsBack(card, focus.on, focus.taskProjects),
  };
});

/**
 * Whether the person is typing in the window, as `typingHold.ts` reads it
 * from focus and input events, which a unit test has no page for; its own
 * reading is the typing-hold journey's (tests/e2e/quiet-mode.spec.ts).
 */
const typing = vi.hoisted(() => ({ now: false, watched: 0 }));
vi.mock("./typingHold", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./typingHold")>()),
  typingInWindow: () => typing.now,
  watchTypingHold: () => {
    typing.watched += 1;
  },
}));

const ready = (id: string, overrides: Partial<Card> = {}) =>
  card({ id, status: "ready", actions: DECIDE, body: id, ...overrides });
const state = () => useShellStore.getState();
const stackIds = () => stackOf(state()).map((entry) => entry.id);
const shownId = () => shownEntry(state())?.id;
const waiting = () => quietWaitingCards(state()).map((item) => item.id);
const quiet = (on: boolean) => {
  useShellStore.setState({ quietMode: on });
  state().applyHold();
};

const reset = () => {
  focus.on = null;
  focus.taskProjects = new Map([
    ["inf-1", "repo-inf"],
    ["web-1", "repo-web"],
  ]);
  typing.now = false;
  typing.watched = 0;
  takeCharacterNotice();
  resetShell();
};
beforeEach(reset);
afterEach(reset);

// Issue #1801: "an overall quiet mode" in which "no new card comes to the
// front or pops up on its own", each waiting in its task with a count of
// what waits, until the person asks for them.
describe("quiet mode holds every card off the stage (docs/quiet-mode.md)", () => {
  it("takes the stage's cards off when it turns on, holds arrivals, and brings each back in place when it turns off", () => {
    state().applyCards([ready("first"), ready("second")]);
    expect(shownId()).toBe("first");

    quiet(true);
    expect(stackIds()).toEqual([]);
    expect(waiting()).toEqual(["first", "second"]);

    const continuity = ready("continuity", { holdsPlace: true });
    state().applyCards([ready("first"), ready("second"), continuity, ready("late")]);
    expect(stackIds()).toEqual([]);
    expect(waiting()).toEqual(["first", "second", "continuity", "late"]);
    expect(takeCharacterNotice()).toBe(false);

    quiet(false);
    expect(stackIds()).toEqual(["first", "second", "continuity", "late"]);
    expect(waiting()).toEqual([]);
    // The stage was empty, so the first new card comes up, as after a close.
    expect(shownId()).toBe("continuity");
    expect(state().unreadCardIds).toEqual(["late"]);
  });

  it("lets a card the person points at through while it stays on, until it turns off and on again", () => {
    state().applyCards([ready("first"), ready("second")]);
    quiet(true);

    expect(state().focusCard("second")).toBe(true);
    expect(stackIds()).toEqual(["second"]);
    expect(shownId()).toBe("second");
    expect(state().quietMode).toBe(true);
    expect(waiting()).toEqual(["first"]);
    state().applyCards([ready("first"), ready("second", { body: "second, revised" })]);
    expect(stackIds()).toEqual(["second"]);

    quiet(false);
    quiet(true);
    expect(stackIds()).toEqual([]);
  });

  it("shows every waiting card when asked, the first in stack order in front, and holds the next arrival", () => {
    state().applyCards([ready("first"), ready("second")]);
    quiet(true);
    state().applyCards([ready("first"), ready("second"), ready("third")]);

    state().showQuietCards();
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(shownId()).toBe("first");
    expect(waiting()).toEqual([]);
    expect(state().quietMode).toBe(true);

    state().applyCards([ready("first"), ready("second"), ready("third"), ready("fourth")]);
    expect(stackIds()).toEqual(["first", "second", "third"]);
    expect(waiting()).toEqual(["fourth"]);
  });

  it("counts and shows only the cards the project focus lets through", () => {
    const inf = ready("inf", { taskId: "inf-1" });
    const web = ready("web", { taskId: "web-1" });
    const mate = ready("mate");
    state().applyCards([web, inf, mate]);
    focus.on = "repo-inf";
    quiet(true);
    expect(waiting()).toEqual(["inf", "mate"]);

    state().showQuietCards();
    expect(stackIds()).toEqual(["inf", "mate"]);
    expect(state().heldBackCardIds).toEqual(["web"]);
  });

  it("counts nothing while it is off", () => {
    focus.on = "repo-inf";
    state().applyCards([ready("web", { taskId: "web-1" })]);
    expect(state().heldBackCardIds).toEqual(["web"]);
    expect(waiting()).toEqual([]);
  });
});

// Issue #1801: "even with quiet mode off, while the person types anywhere in
// Infinitary, including the main message box, no new card comes to the
// front until they send or stop typing".
describe("a card that would take the stage waits while the person types (docs/quiet-mode.md)", () => {
  it("holds a card arriving on an empty stage, and shows it once typing stops", () => {
    state().applyCards([]);
    typing.now = true;
    state().applyCards([ready("arrival")]);
    expect(stackIds()).toEqual([]);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
    expect(typing.watched).toBe(1);

    typing.now = false;
    state().releaseTypingHold();
    expect(stackIds()).toEqual(["arrival"]);
    expect(shownId()).toBe("arrival");
    expect(state().typingHeldCardIds).toEqual([]);
  });

  it("holds a declared continuity card behind the shown one, lets an ordinary card land behind, and the held card waits as new", () => {
    state().applyCards([ready("shown")]);
    typing.now = true;
    const continuity = ready("continuity", { holdsPlace: true });
    state().applyCards([ready("shown"), continuity, ready("ordinary")]);
    expect(stackIds()).toEqual(["shown", "ordinary"]);
    expect(shownId()).toBe("shown");
    expect(state().typingHeldCardIds).toEqual(["continuity"]);

    typing.now = false;
    state().releaseTypingHold();
    expect(stackIds()).toEqual(["shown", "continuity", "ordinary"]);
    expect(shownId()).toBe("shown");
    expect(state().unreadCardIds).toEqual(["ordinary", "continuity"]);
  });

  it("lets a held card the person points at come at once", () => {
    state().applyCards([]);
    typing.now = true;
    state().applyCards([ready("arrival")]);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
    expect(state().focusCard("arrival")).toBe(true);
    expect(stackIds()).toEqual(["arrival"]);
    expect(state().typingHeldCardIds).toEqual([]);
  });

  it("forgets a held card that leaves before typing stops", () => {
    state().applyCards([]);
    typing.now = true;
    state().applyCards([ready("arrival")]);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
    state().applyCards([]);
    expect(state().typingHeldCardIds).toEqual([]);
  });
});

/**
 * The two rules issue #1801 sets, checked over every order of events up to
 * a bound rather than by examples (docs/quiet-mode.md):
 *
 * 1. While quiet mode is on, every card on the stack is one the person
 *    brought there since quiet mode last turned on, by pointing at it or
 *    asking for the waiting cards; turning it off brings back every card it
 *    held.
 * 2. With quiet mode off, while the person types, an arriving card never
 *    changes which card is shown, and once typing stops every card the typing
 *    held is back on the stack.
 *
 * Every sequence of up to `DEPTH` events from `EVENTS` runs on the real store
 * from each of `STARTS`, three cards in play, one declared to take the stage.
 */
describe("quiet mode and the typing hold over every order of events (bounded check)", () => {
  const DEPTH = 4;
  const CARDS = {
    a: ready("a"),
    b: ready("b"),
    c: ready("c", { holdsPlace: true }),
  } as const;
  type Id = keyof typeof CARDS;
  const IDS = Object.keys(CARDS) as Id[];
  type Event =
    | { kind: "arrive" | "leave" | "point"; id: Id }
    | { kind: "quiet" | "show" | "typing" | "next" };
  const EVENTS: Event[] = [
    ...IDS.flatMap((id) =>
      (["arrive", "leave", "point"] as const).map((kind) => ({ kind, id }) as Event),
    ),
    { kind: "quiet" },
    { kind: "show" },
    { kind: "typing" },
    { kind: "next" },
  ];
  const describeEvent = (event: Event) =>
    "id" in event ? `${event.kind} ${event.id}` : event.kind;
  /** An empty stage, and one card already shown, so each sequence reaches one event further. */
  const STARTS: Id[][] = [[], ["a"]];

  /** Runs one sequence, returning what broke a rule, if anything did. */
  function run(start: Id[], sequence: Event[]): string | undefined {
    reset();
    let open: Id[] = [...start];
    state().applyCards(open.map((id) => CARDS[id]));
    let brought = new Set<string>();
    for (const [step, event] of sequence.entries()) {
      const shownBefore = shownId();
      const typingBefore = typing.now;
      const quietBefore = state().quietMode;
      switch (event.kind) {
        case "arrive":
          if (!open.includes(event.id)) open = [...open, event.id];
          state().applyCards(open.map((id) => CARDS[id]));
          break;
        case "leave":
          open = open.filter((id) => id !== event.id);
          state().applyCards(open.map((id) => CARDS[id]));
          break;
        case "point":
          if (state().focusCard(event.id) && state().quietMode) brought.add(event.id);
          break;
        case "quiet":
          brought = new Set();
          quiet(!state().quietMode);
          break;
        case "show":
          for (const card of quietWaitingCards(state())) brought.add(card.id);
          state().showQuietCards();
          break;
        case "typing":
          typing.now = !typing.now;
          if (!typing.now) state().releaseTypingHold();
          break;
        case "next":
          state().nextCard();
          break;
      }
      const where = `from [${start.join(", ")}] after ${sequence
        .slice(0, step + 1)
        .map(describeEvent)
        .join(", ")}`;
      const stack = stackIds();
      const quietNow = state().quietMode;
      if (quietNow) {
        const stray = stack.filter((id) => !brought.has(id));
        if (stray.length > 0) return `${where}: quiet mode let ${stray.join(", ")} on unasked`;
      }
      const back = new Set([...stack, ...state().typingHeldCardIds]);
      if (event.kind === "quiet" && !quietNow && open.some((id) => !back.has(id)))
        return `${where}: turning quiet mode off left ${open.filter((id) => !back.has(id)).join(", ")} held`;
      if (event.kind === "arrive" && typingBefore && !quietBefore && shownId() !== shownBefore)
        return `${where}: an arrival while typing showed ${shownId()} in place of ${shownBefore}`;
      if (
        event.kind === "typing" &&
        !typing.now &&
        !quietNow &&
        open.some((id) => !stack.includes(id))
      )
        return `${where}: typing stopped and ${open.filter((id) => !stack.includes(id)).join(", ")} stayed held`;
    }
    return undefined;
  }

  it(`holds for every sequence of up to ${DEPTH} events from each start`, () => {
    const total = STARTS.length * EVENTS.length ** DEPTH;
    let ran = 0;
    let broken: string | undefined;
    for (const start of STARTS) {
      for (let n = 0; n < EVENTS.length ** DEPTH && !broken; n++) {
        const sequence: Event[] = [];
        for (let rest = n, i = 0; i < DEPTH; i++, rest = Math.floor(rest / EVENTS.length)) {
          sequence.push(EVENTS[rest % EVENTS.length] as Event);
        }
        broken = run(start, sequence);
        ran++;
      }
    }
    expect(broken).toBeUndefined();
    expect(ran).toBe(total);
  });
});
