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
const typing = vi.hoisted(() => ({ now: false, inShownCard: false, watched: 0 }));
vi.mock("./typingHold", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./typingHold")>()),
  typingInWindow: () => typing.now,
  watchTypingHold: () => {
    typing.watched += 1;
  },
}));
/** Whether that typing is in the shown card's own field, which `typingInCard.ts` reads from focus. */
vi.mock("./typingInCard", () => ({ typingInShownCard: () => typing.inShownCard }));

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
  typing.inShownCard = false;
  typing.watched = 0;
  takeCharacterNotice();
  vi.unstubAllGlobals();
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

  it("holds a declared continuity card behind the shown one, lets an ordinary card land behind, and brings the held card to the front once typing stops", () => {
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
    expect(shownId()).toBe("continuity");
    expect(state().unreadCardIds).toEqual(["ordinary"]);
  });

  // docs/card-authoring.md, "Declared continuity": a declared card arriving
  // while the person types in the shown card waits as new, one page away.
  it("lets a declared card arriving while the person types in the shown card wait as new, and leaves it there once typing stops", () => {
    state().applyCards([ready("shown")]);
    typing.now = true;
    typing.inShownCard = true;
    const continuity = ready("continuity", { holdsPlace: true });
    state().applyCards([ready("shown"), continuity]);
    expect(stackIds()).toEqual(["shown", "continuity"]);
    expect(state().typingHeldCardIds).toEqual([]);

    typing.now = false;
    typing.inShownCard = false;
    state().releaseTypingHold();
    expect(shownId()).toBe("shown");
    expect(state().unreadCardIds).toEqual(["continuity"]);
  });

  it("leaves a declared card held while typing elsewhere waiting as new when typing stops with focus in the shown card", () => {
    state().applyCards([ready("shown")]);
    typing.now = true;
    const continuity = ready("continuity", { holdsPlace: true });
    state().applyCards([ready("shown"), continuity]);
    expect(state().typingHeldCardIds).toEqual(["continuity"]);

    typing.now = false;
    typing.inShownCard = true;
    state().releaseTypingHold();
    expect(stackIds()).toEqual(["shown", "continuity"]);
    expect(shownId()).toBe("shown");
    expect(state().unreadCardIds).toEqual(["continuity"]);
  });

  it("brings the cards put aside back at once when the person asks while typing, and holds one arriving again later", async () => {
    let owned: Card[] = [ready("first", { minimized: true }), ready("second", { minimized: true })];
    const minimize = vi.fn(async (id: string) => {
      owned = owned.map((item) => (item.id === id ? { ...item, minimized: undefined } : item));
      state().applyCards(owned);
      return { ok: true as const };
    });
    vi.stubGlobal("window", { infinitary: { cards: { minimize, list: async () => owned } } });
    state().applyCards(owned);
    expect(stackIds()).toEqual([]);

    typing.now = true;
    state().bringBackEveryCard();
    await vi.waitFor(() => expect(stackIds()).toEqual(["first", "second"]));
    expect(state().typingHeldCardIds).toEqual([]);
    expect(shownId()).toBe("first");

    state().applyCards([]);
    state().applyCards([ready("second")]);
    expect(stackIds()).toEqual([]);
    expect(state().typingHeldCardIds).toEqual(["second"]);
  });

  it("leaves a held card the person let through by showing quiet mode's cards where it is once typing stops", () => {
    state().applyCards([]);
    typing.now = true;
    state().applyCards([ready("arrival")]);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
    quiet(true);
    state().showQuietCards();
    state().applyCards([ready("arrival"), ready("later")]);
    expect(state().focusCard("later")).toBe(true);
    quiet(false);
    expect(stackIds()).toEqual(["arrival", "later"]);
    expect(shownId()).toBe("later");

    typing.now = false;
    state().releaseTypingHold();
    expect(stackIds()).toEqual(["arrival", "later"]);
    expect(shownId()).toBe("later");
    expect(state().typingHeldCardIds).toEqual([]);
  });

  it("keeps a held card the person brought back after another window put it aside on the stack once quiet mode turns on and off", async () => {
    let owned: Card[] = [];
    const minimize = vi.fn(async (id: string) => {
      owned = owned.map((item) => (item.id === id ? { ...item, minimized: undefined } : item));
      state().applyCards(owned);
      return { ok: true as const };
    });
    vi.stubGlobal("window", { infinitary: { cards: { minimize, list: async () => owned } } });
    state().applyCards(owned);
    typing.now = true;
    owned = [ready("arrival")];
    state().applyCards(owned);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
    owned = [ready("arrival", { minimized: true })];
    state().applyCards(owned);

    state().bringBackEveryCard();
    await vi.waitFor(() => expect(stackIds()).toEqual(["arrival"]));
    quiet(true);
    quiet(false);
    expect(stackIds()).toEqual(["arrival"]);
  });

  it("lets a held card the person points at come at once, and holds it arriving again later", () => {
    state().applyCards([]);
    typing.now = true;
    state().applyCards([ready("arrival")]);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
    expect(state().focusCard("arrival")).toBe(true);
    expect(stackIds()).toEqual(["arrival"]);
    expect(state().typingHeldCardIds).toEqual([]);

    state().applyCards([]);
    state().applyCards([ready("arrival")]);
    expect(stackIds()).toEqual([]);
    expect(state().typingHeldCardIds).toEqual(["arrival"]);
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
 *    asking for the waiting cards; turning it off takes no card off the
 *    stack and brings back every card it held.
 * 2. With quiet mode off, while the person types, an arriving card never
 *    changes which card is shown; once typing stops, every open card is on
 *    the stack, and a card that would have come to the front as it arrived
 *    comes then: a declared one takes the stage, and on an empty stage one
 *    of the held cards comes up.
 *
 * Every sequence of up to `DEPTH` events from `EVENTS` runs on the real store after
 * each of `STARTS`, three cards in play, one declared to take the stage.
 * The person types outside the shown card throughout.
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
  /**
   * The events each sequence follows, checked as it is: none, one card
   * shown, one held as it arrived on an empty stage while the person types,
   * and a declared card held behind a shown one, so the sequences reach
   * further where the typing hold has something to hold.
   */
  const STARTS: Event[][] = [
    [],
    [{ kind: "arrive", id: "a" }],
    [{ kind: "typing" }, { kind: "arrive", id: "a" }],
    [{ kind: "arrive", id: "a" }, { kind: "typing" }, { kind: "arrive", id: "c" }],
  ];

  /** Runs one sequence after its start, returning what broke a rule, if anything did. */
  function run(start: Event[], following: Event[]): string | undefined {
    reset();
    const sequence = [...start, ...following];
    let open: Id[] = [];
    state().applyCards([]);
    // Cards the person brought onto the stack since quiet mode last turned on.
    let brought = new Set<string>();
    // Cards that arrived while the person typed where they would have come to the front.
    let pending: Id[] = [];
    for (const [step, event] of sequence.entries()) {
      const shownBefore = shownId();
      const stackBefore = stackIds();
      const typingBefore = typing.now;
      const quietBefore = state().quietMode;
      switch (event.kind) {
        case "arrive":
          if (
            !open.includes(event.id) &&
            typing.now &&
            !state().quietMode &&
            (stackBefore.length === 0 || CARDS[event.id].holdsPlace === true)
          )
            pending = [...pending, event.id];
          if (!open.includes(event.id)) open = [...open, event.id];
          state().applyCards(open.map((id) => CARDS[id]));
          break;
        case "leave":
          open = open.filter((id) => id !== event.id);
          pending = pending.filter((id) => id !== event.id);
          state().applyCards(open.map((id) => CARDS[id]));
          break;
        case "point":
          if (state().focusCard(event.id)) {
            if (state().quietMode) brought.add(event.id);
            pending = pending.filter((id) => id !== event.id);
          }
          break;
        case "quiet":
          brought = new Set();
          quiet(!state().quietMode);
          break;
        case "show":
          for (const card of quietWaitingCards(state())) {
            brought.add(card.id);
            pending = pending.filter((id) => id !== card.id);
          }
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
      const where = `after ${sequence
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
      if (event.kind === "quiet" && !quietNow && stackBefore.some((id) => !stack.includes(id)))
        return `${where}: turning quiet mode off took ${stackBefore.filter((id) => !stack.includes(id)).join(", ")} off the stack`;
      if (event.kind === "arrive" && typingBefore && !quietBefore && shownId() !== shownBefore)
        return `${where}: an arrival while typing showed ${shownId()} in place of ${shownBefore}`;
      if (event.kind === "typing" && !typing.now) {
        const due = pending.filter((id) => open.includes(id));
        pending = [];
        if (!quietNow) {
          if (open.some((id) => !stack.includes(id)))
            return `${where}: typing stopped and ${open.filter((id) => !stack.includes(id)).join(", ")} stayed held`;
          const declared = due.find((id) => CARDS[id].holdsPlace === true);
          if (declared !== undefined && shownId() !== declared)
            return `${where}: typing stopped and ${declared} stayed behind ${shownId()}`;
          if (due.length > 0 && stackBefore.length === 0 && !due.includes(shownId() as Id))
            return `${where}: typing stopped on an empty stage and ${shownId()} came up in place of ${due.join(" or ")}`;
        }
      }
    }
    return undefined;
  }

  it(`holds for every sequence of up to ${DEPTH} events after each start`, {
    timeout: 60_000,
  }, () => {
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
