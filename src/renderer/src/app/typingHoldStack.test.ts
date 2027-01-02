import type { Card } from "@shared/cards";
import { type ChangeOutcome, pressOf } from "@shared/changePresses";
import type { InvokeChannel } from "@shared/ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeCharacterNotice } from "../character/emoteSignal";
import { pressTogether } from "./predictedCards";
import { shownEntry, stackOf } from "./stack";
import { useShellStore } from "./store";
import { card, DECIDE, pressesGoAtOnce, resetShell, settle, throughDoor } from "./storeTestKit";

/**
 * Whether the person is typing in the window, as `typingHold.ts` reads it
 * from focus and input events, which a unit test has no page for; its own
 * reading is the typing-hold journey's (tests/e2e/typing-hold.spec.ts).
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

const reset = () => {
  // A press under way is window memory outside the store's state.
  state().forgetCards();
  typing.now = false;
  typing.inShownCard = false;
  typing.watched = 0;
  takeCharacterNotice();
  vi.unstubAllGlobals();
  resetShell();
};
beforeEach(reset);
afterEach(reset);

// Issue #1801: while the person types "anywhere in Infinitary, including the
// main message box, no new card comes to the front until they send or stop
// typing".
describe("a card that would take the stage waits while the person types (docs/typing-hold.md)", () => {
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

  it("brings the cards put aside back at the press when the person asks while typing, and holds one arriving again later", async () => {
    let owned: Card[] = [ready("first", { minimized: true }), ready("second", { minimized: true })];
    const minimize = vi.fn(async (id: string) => {
      owned = owned.map((item) => (item.id === id ? { ...item, minimized: undefined } : item));
      return { ok: true as const };
    });
    vi.stubGlobal("window", {
      infinitary: throughDoor({ cards: { minimize, list: async () => owned } }),
    });
    state().applyCards(owned);
    expect(stackIds()).toEqual([]);

    typing.now = true;
    state().bringBackEveryCard();
    expect(stackIds()).toEqual(["first", "second"]);
    expect(state().typingHeldCardIds).toEqual([]);
    expect(shownId()).toBe("first");

    await settle();
    state().applyCards(owned);
    expect(stackIds()).toEqual(["first", "second"]);
    expect(state().typingHeldCardIds).toEqual([]);

    state().applyCards([]);
    state().applyCards([ready("second")]);
    expect(stackIds()).toEqual([]);
    expect(state().typingHeldCardIds).toEqual(["second"]);
  });

  // restoreCard and bringBackEveryCard: a bring back the window does not draw
  // at the press comes with the home's list, which the window reads again.
  it("brings the cards put aside back as the home's list comes, when the window could not draw them at the press", async () => {
    let owned: Card[] = [ready("first", { minimized: true }), ready("second", { minimized: true })];
    const minimize = vi.fn(async (id: string) => {
      owned = owned.map((item) => (item.id === id ? { ...item, minimized: undefined } : item));
      return { ok: true as const };
    });
    vi.stubGlobal("window", { infinitary: { cards: { minimize, list: async () => owned } } });
    state().applyCards(owned);

    typing.now = true;
    state().bringBackEveryCard();
    expect(stackIds()).toEqual([]);
    await settle();
    expect(stackIds()).toEqual(["first", "second"]);
    expect(state().typingHeldCardIds).toEqual([]);
    expect(shownId()).toBe("first");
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

// The maintainers' review of the typing hold's pull request, point 3: a card
// a refused press returns carries the reason the press failed, so the typing
// hold never takes it off the stack (docs/typing-hold.md, "What it holds").
describe("a card a refused press returns while the person types", () => {
  const REFUSAL = "This card changed while you pressed.";
  beforeEach(pressesGoAtOnce);
  /** A window whose card presses wait for the answer the test gives them. */
  function pressing(cards: Card[]) {
    const answers: ((value: unknown) => void)[] = [];
    const act = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    vi.stubGlobal("window", {
      infinitary: throughDoor({ cards: { act, list: async () => cards } }),
    });
    state().applyCards(cards);
    return answers;
  }

  it("comes back in front of an empty stage with its reason", async () => {
    const answers = pressing([ready("only")]);
    typing.now = true;
    const pressed = state().actOnCard("only", "go");
    expect(stackIds()).toEqual([]);

    answers[0]?.({ refusal: REFUSAL });
    await pressed;
    expect(stackIds()).toEqual(["only"]);
    expect(shownId()).toBe("only");
    expect(state().typingHeldCardIds).toEqual([]);
    expect(state().cardActionErrors.only).toBe(REFUSAL);
  });

  it("comes back in front of the card behind it with its reason", async () => {
    // Behind a shown card the hold only ever takes a declared card, so an
    // ordinary one would come back whatever the hold did with returned cards.
    const answers = pressing([ready("first", { holdsPlace: true }), ready("second")]);
    typing.now = true;
    const pressed = state().actOnCard("first", "go");
    expect(shownId()).toBe("second");

    answers[0]?.({ refusal: REFUSAL });
    await pressed;
    expect(stackIds()).toEqual(["first", "second"]);
    expect(shownId()).toBe("first");
    expect(state().typingHeldCardIds).toEqual([]);
    expect(state().cardActionErrors.first).toBe(REFUSAL);
  });
});

// A card the person's own press brings is never held (docs/typing-hold.md,
// "What it holds"), and Undo on a press that closed a card is such a press
// (primitives/predicted-changes.md, "The wait before a send").
describe("a card taken back with Undo while the person types", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    { stage: "an empty stage", cards: [ready("only")] },
    // Behind a shown card the hold only ever takes a declared card.
    { stage: "the card behind it", cards: [ready("first", { holdsPlace: true }), ready("second")] },
  ])("comes back in front of $stage, and nothing is sent", async ({ cards }) => {
    const act = vi.fn(async () => ({}));
    vi.stubGlobal("window", {
      infinitary: throughDoor({ cards: { act, list: async () => cards } }),
    });
    state().applyCards(cards);
    const pressedId = cards[0]?.id ?? "";
    typing.now = true;
    const pressed = state().actOnCard(pressedId, "go");
    await settle();
    expect(stackIds()).not.toContain(pressedId);

    state().undoPress();
    await pressed;
    expect(shownId()).toBe(pressedId);
    expect(stackIds()).toEqual(cards.map((one) => one.id));
    expect(state().typingHeldCardIds).toEqual([]);
    expect(act).not.toHaveBeenCalled();
  });
});

/**
 * The rule issue #1801 sets for typing, checked over every order of events
 * up to a bound rather than by examples (docs/typing-hold.md): while the
 * person types, an arriving card never comes to the front - the shown card
 * stays, or when the same push takes it away, a card already on the stack
 * comes up, or none; once typing stops, every open card not put aside is on
 * the stack, and a card that would have come to the front as it arrived
 * comes then: a declared one takes the stage, and on an empty stage one of
 * the held cards comes up. A card the person's own press brings is never
 * held: one a refused press returns comes back in front, and the cards
 * brought back from aside are on the stack at the press.
 *
 * Every sequence of up to `DEPTH` events from `EVENTS` runs on the real store after
 * each of `STARTS`, three cards in play, one declared to take the stage.
 * The person types outside the shown card throughout. A `swap` is one push
 * that takes the shown card away and brings a card, as the core's grouped
 * pushes can (`cardBroadcast.ts`), a case the maintainers' review of the
 * typing hold's pull request found. A `refuse` and a `back` are presses the
 * window draws (primitives/predicted-changes.md), told to the store as the
 * change door tells it (`createChangeDoor`): a press on the shown card that
 * the home refuses, and bringing every card put aside back, which the home
 * takes and its list then shows - the review's point 3.
 */
describe("the typing hold over every order of events (bounded check)", () => {
  const DEPTH = 4;
  const CARDS = {
    a: ready("a"),
    b: ready("b"),
    c: ready("c", { holdsPlace: true }),
  } as const;
  type Id = keyof typeof CARDS;
  const IDS = Object.keys(CARDS) as Id[];
  type Event =
    | { kind: "arrive" | "leave" | "point" | "swap"; id: Id }
    | { kind: "typing" | "next" | "refuse" | "aside" | "back" };
  const EVENTS: Event[] = [
    ...IDS.flatMap((id) =>
      (["arrive", "leave", "point", "swap"] as const).map((kind) => ({ kind, id }) as Event),
    ),
    { kind: "typing" },
    { kind: "next" },
    { kind: "refuse" },
    { kind: "aside" },
    { kind: "back" },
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
  let requests = 0;
  /** One change request as the change door tells the store of it (`createChangeDoor`): the press it draws. */
  const press = (channel: "inf:cards:act" | "inf:cards:minimize", args: unknown[]): number => {
    requests += 1;
    const drawn = pressOf(channel, args);
    state().followChange({
      phase: "sent",
      id: requests,
      channel,
      ...(drawn ? { press: drawn } : {}),
    });
    return requests;
  };
  const settled = (id: number, channel: InvokeChannel, outcome: ChangeOutcome) =>
    state().followChange({ phase: "settled", id, channel, outcome });

  /** Runs one sequence after its start, returning what broke a rule, if anything did. */
  function run(start: Event[], following: Event[]): string | undefined {
    reset();
    const sequence = [...start, ...following];
    let open: Id[] = [];
    let aside: Id[] = [];
    const listed = () =>
      open.map((id) =>
        aside.includes(id) ? { ...CARDS[id], minimized: true as const } : CARDS[id],
      );
    state().applyCards([]);
    // Cards that arrived while the person typed where they would have come to the front.
    let pending: Id[] = [];
    for (const [step, event] of sequence.entries()) {
      const shownBefore = shownId();
      const stackBefore = stackIds();
      const typingBefore = typing.now;
      const where = `after ${sequence
        .slice(0, step + 1)
        .map(describeEvent)
        .join(", ")}`;
      switch (event.kind) {
        case "arrive":
          if (
            !open.includes(event.id) &&
            typing.now &&
            (stackBefore.length === 0 || CARDS[event.id].holdsPlace === true)
          )
            pending = [...pending, event.id];
          if (!open.includes(event.id)) open = [...open, event.id];
          state().applyCards(listed());
          break;
        case "leave":
          open = open.filter((id) => id !== event.id);
          aside = aside.filter((id) => id !== event.id);
          pending = pending.filter((id) => id !== event.id);
          state().applyCards(listed());
          break;
        case "swap": {
          // With no card shown, the stage is empty and the arrival would come up too.
          if (!open.includes(event.id) && typing.now) pending = [...pending, event.id];
          open = [...open.filter((id) => id !== shownBefore), event.id].filter(
            (id, index, all) => all.indexOf(id) === index,
          );
          aside = aside.filter((id) => open.includes(id));
          state().applyCards(listed());
          break;
        }
        case "point":
          if (state().focusCard(event.id)) pending = pending.filter((id) => id !== event.id);
          break;
        case "typing":
          typing.now = !typing.now;
          if (!typing.now) state().releaseTypingHold();
          break;
        case "next":
          state().nextCard();
          break;
        case "refuse": {
          const id = shownBefore as Id | undefined;
          if (id === undefined || !open.includes(id)) break;
          const request = press("inf:cards:act", [id, "go"]);
          settled(request, "inf:cards:act", "refused");
          if (shownId() !== id || state().typingHeldCardIds.includes(id))
            return `${where}: the refused ${id} came back as ${shownId()}, held ${state().typingHeldCardIds.join(", ")}`;
          break;
        }
        case "aside": {
          const id = shownBefore as Id | undefined;
          if (id === undefined || !open.includes(id)) break;
          aside = [...aside, id];
          pending = pending.filter((held) => held !== id);
          state().applyCards(listed());
          break;
        }
        case "back": {
          if (aside.length === 0) break;
          const back = aside;
          const sent: number[] = [];
          pressTogether(() => {
            for (const id of back) sent.push(press("inf:cards:minimize", [id, false]));
          });
          const after = stackIds();
          const held = state().typingHeldCardIds;
          if (back.some((id) => !after.includes(id) || held.includes(id)))
            return `${where}: brought back ${back.join(", ")} and the stack read ${after.join(", ")}, held ${held.join(", ")}`;
          for (const id of sent) settled(id, "inf:cards:minimize", "accepted");
          aside = [];
          state().applyCards(listed());
          break;
        }
      }
      const stack = stackIds();
      if ((event.kind === "arrive" || event.kind === "swap") && typingBefore) {
        const shown = shownId();
        const shownStayed = shownBefore !== undefined && open.includes(shownBefore as Id);
        if (
          shownStayed ? shown !== shownBefore : shown !== undefined && !stackBefore.includes(shown)
        )
          return `${where}: an arrival while typing showed ${shown} in place of ${shownBefore}`;
      }
      if (event.kind === "typing" && !typing.now) {
        const due = pending.filter((id) => open.includes(id) && !aside.includes(id));
        pending = [];
        const missing = open.filter((id) => !aside.includes(id) && !stack.includes(id));
        if (missing.length > 0)
          return `${where}: typing stopped and ${missing.join(", ")} stayed held`;
        const declared = due.find((id) => CARDS[id].holdsPlace === true);
        if (declared !== undefined && shownId() !== declared)
          return `${where}: typing stopped and ${declared} stayed behind ${shownId()}`;
        if (due.length > 0 && stackBefore.length === 0 && !due.includes(shownId() as Id))
          return `${where}: typing stopped on an empty stage and ${shownId()} came up in place of ${due.join(" or ")}`;
      }
    }
    return undefined;
  }

  it(`holds for every sequence of up to ${DEPTH} events after each start`, {
    timeout: 120_000,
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
