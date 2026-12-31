import type { PanelRest } from "@shared/plugins/panelActionIds";
import { expect, it } from "vitest";
import type { StackEntry } from "../../app/stack";
import { entryToPrepare, unpreparable } from "../../app/stage/entryView";
import {
  emptySlots,
  retireSlot,
  revealSlot,
  type StageSlots,
  selectSlots,
  slotRoles,
} from "../../cards/stageSlots";
import { createRowRest } from "../../frameRealm/rowRest";
import { pointedCard } from "./pointedCard";

/**
 * Preparing the card of the row pointed at, over every order of events up to
 * a bound, on the real page watcher, pointing store and stage slots.
 *
 * Intent: "but what if i move my mouse quickly over a ton of rows? would this
 * then load a ton of cards all at the same time?", and the approved answer:
 * the row you point at, one card at a time.
 *
 * The rules, at every step:
 * - at most one card is prepared, and none in a hidden or resting window;
 * - a put-aside card is prepared only once its row was rested on: the pointer
 *   still for 50 ms, the keyboard's focus not sweeping, or a button down;
 * - a press shows the pressed row's card, on the page prepared for it, as the
 *   stack holds the card now;
 * - no put-aside card is shown before its row was pressed;
 * - with the row left, its card is no longer prepared.
 */

type Row = "a" | "b" | "none";
const EVENTS = [
  "over a",
  "over b",
  "over none",
  "leave",
  "move",
  "10 ms",
  "50 ms",
  "down",
  "click",
  "cancel",
  "ring a",
  "held arrow to b",
  "arrow up",
  "enter",
  "revise a",
  "opened",
  "moves done",
  "close",
  "hide or show",
  "rest or touch",
] as const;
type Event = (typeof EVENTS)[number];

const FRAME = {} as HTMLIFrameElement;
const entry = (id: string, body = "first") => ({ id, body }) as unknown as StackEntry;

/** A window with the Tasks panel, and `stack` on its stage. */
function world(stack: string[]) {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const clock = {
    after: (ms: number, run: () => void) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((one) => one !== timer);
      };
    },
  };
  const pass = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((one) => one.at <= until).sort((x, y) => x.at - y.at)[0];
      if (!due) break;
      timers = timers.filter((one) => one !== due);
      now = due.at;
      due.run();
    }
    now = until;
  };

  let cards = new Map([...stack, "a", "b"].map((id) => [id, entry(id)]));
  let shown: string | null = stack[0] ?? null;
  let settled = true;
  let hidden = false;
  let resting = false;
  let slots: StageSlots<string> = emptySlots();
  let prepared: StackEntry | undefined;

  // What the person did, kept apart from what the code made of it.
  let over: Row | null = null;
  let ring: Row | null = null;
  let sweeping = false;
  let still = 0;
  let downOn: Row | null = null;
  let opening: { row: "a" | "b"; done: () => void } | null = null;
  const rested = new Set<string>();
  const pressed = new Set<string>();
  const everPrepared = new Set<string>();

  const rest = createRowRest((said: PanelRest) => {
    const card = said && said.taskId !== "none" ? said.taskId : null;
    pointedCard.rest(FRAME, card, said?.by);
  }, clock);

  const render = () => {
    const at = pointedCard.get();
    const next = entryToPrepare(
      at === null ? undefined : cards.get(at),
      shown === null
        ? undefined
        : [...stack].map((id) => cards.get(id)).find((c) => c && c.id !== shown),
      shown ?? undefined,
    );
    prepared =
      next.entry && unpreparable(next.entry, !hidden, resting) === null && (!next.waits || settled)
        ? next.entry
        : undefined;
    slots = selectSlots(slots, shown, prepared?.id ?? null, "drawing");
  };
  const open = async (row: Row) => {
    if (row === "none" || opening) return;
    let done = () => {};
    const shownAt = new Promise<void>((resolve) => {
      done = resolve;
    });
    pressed.add(row);
    opening = { row, done };
    void pointedCard.through(() => shownAt);
  };

  const may: Record<Event, () => boolean> = {
    "over a": () => over !== "a" && downOn === null,
    "over b": () => over !== "b" && downOn === null,
    "over none": () => over !== "none" && downOn === null,
    leave: () => over !== null && downOn === null,
    move: () => over !== null && downOn === null,
    "10 ms": () => true,
    "50 ms": () => true,
    down: () => over !== null && downOn === null && opening === null,
    click: () => downOn !== null,
    cancel: () => downOn !== null,
    "ring a": () => ring !== "a" && downOn === null,
    "held arrow to b": () => ring === "a",
    "arrow up": () => sweeping,
    enter: () => ring !== null && opening === null,
    "revise a": () => cards.get("a") !== undefined,
    opened: () => opening !== null,
    "moves done": () => !settled,
    close: () => shown !== null && opening === null,
    "hide or show": () => true,
    "rest or touch": () => true,
  };
  const noteStill = () => {
    if (over && ring === null && still >= 50) rested.add(over);
  };
  const point = (row: Row | null) => {
    rest.pointing();
    if (over !== null || ring !== null) rest.name(null);
    ring = null;
    sweeping = false;
    over = row;
    still = 0;
    if (row) {
      rest.name(row);
      rest.moved();
    }
  };
  const focus = (row: Row) => {
    rest.name(null);
    ring = row;
    rest.name(row);
  };
  const wait = (ms: number) => {
    pass(ms);
    still += ms;
    noteStill();
  };
  const step: Record<Event, () => void | Promise<void>> = {
    "over a": () => point("a"),
    "over b": () => point("b"),
    "over none": () => point("none"),
    leave: () => point(null),
    move: () => {
      still = 0;
      rest.moved();
    },
    "10 ms": () => wait(10),
    "50 ms": () => wait(50),
    down: () => {
      downOn = over;
      ring = null;
      if (over) rested.add(over);
      rest.pressed();
      // The panel lets go of its row as a button goes down.
      rest.name(null);
    },
    click: async () => {
      const row = downOn as Row;
      downOn = null;
      rest.released();
      await open(row);
    },
    cancel: () => {
      downOn = null;
      rest.released();
    },
    "ring a": () => {
      rest.keyDown(false);
      focus("a");
      rested.add("a");
    },
    "held arrow to b": () => {
      rest.keyDown(true);
      sweeping = true;
      focus("b");
    },
    "arrow up": () => {
      sweeping = false;
      rest.keyUp();
      if (ring) rested.add(ring);
    },
    enter: async () => {
      const row = ring as Row;
      rest.keyDown(false);
      rested.add(row);
      ring = null;
      rest.name(null);
      await open(row);
    },
    "revise a": () => {
      cards = new Map(cards).set("a", entry("a", "second"));
    },
    opened: async () => {
      if (!opening) return;
      const { row, done } = opening;
      const before = slots.warm;
      // The press is shown in the same render that brings the card to the front.
      shown = row;
      settled = false;
      render();
      expect(slots.shown?.id).toBe(row);
      // A window with nothing prepared, or a page put down for its own rest, opens the card anew.
      if (before?.id === row) expect(slots.shown?.key).toBe(before.key);
      opening = null;
      done();
      await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
    },
    "moves done": () => {
      if (slots.shown) slots = revealSlot(slots, slots.shown.key);
      if (slots.outgoing) slots = retireSlot(slots, slots.outgoing.key);
      settled = true;
    },
    close: () => {
      const gone = shown as string;
      pressed.delete(gone);
      shown = stack.find((id) => id !== gone) ?? null;
      settled = false;
    },
    "hide or show": () => {
      hidden = !hidden;
    },
    "rest or touch": () => {
      resting = !resting;
    },
  };

  const check = () => {
    const roles = slotRoles(slots);
    const unseen = roles.filter(({ role }) => role === "warm" || role === "parked");
    expect(unseen.length, "cards prepared at once").toBeLessThanOrEqual(1);
    const warm = unseen[0]?.id;
    if (hidden || resting) expect(warm, "prepared in a hidden or resting window").toBeUndefined();
    if (warm === "a" || warm === "b") {
      expect([...rested], `${warm} prepared with its row never rested on`).toContain(warm);
      expect(prepared, "the prepared card, as the stack holds it").toBe(cards.get(warm));
      everPrepared.add(warm);
    }
    // A row under a button that is down, or whose press is under way, has its card ready to show.
    const awaited = downOn ?? opening?.row;
    if (
      awaited &&
      awaited !== "none" &&
      awaited !== shown &&
      !hidden &&
      !resting &&
      !slots.outgoing
    )
      expect(warm, "the pressed row's card is the one prepared").toBe(awaited);
    for (const { id, role } of roles)
      if ((id === "a" || id === "b") && role === "shown" && !stack.includes(id))
        expect([...pressed], `${id} shown with its row never pressed`).toContain(id);
    if (over === null && ring === null && !awaited && timers.length === 0)
      expect(["a", "b"], "still prepared once its row was left").not.toContain(warm);
  };
  render();
  return {
    may: (event: Event) => may[event](),
    async run(event: Event) {
      await step[event]();
      render();
      check();
    },
    everPrepared,
    end: () => {
      opening?.done();
      over = null;
      ring = null;
      pointedCard.rest(FRAME, null);
    },
  };
}

/** Every sequence of `length` events that can happen, each on a window of its own. */
async function every(
  stack: string[],
  length: number,
): Promise<{ tried: number; prepared: number }> {
  let tried = 0;
  let prepared = 0;
  // The first order that breaks each rule: one run then names every rule broken.
  const broken = new Map<string, string>();
  const from = async (events: Event[]): Promise<void> => {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    pointedCard.letGo();
    const at = world(stack);
    try {
      for (const event of events) await at.run(event);
    } catch (error) {
      const [rule = ""] = String(error).split("\n");
      if (!broken.has(rule)) broken.set(rule, events.join(" > "));
      at.end();
      return;
    }
    const next = events.length < length ? EVENTS.filter(at.may) : [];
    if (next.length === 0) {
      tried += 1;
      if (at.everPrepared.size > 0) prepared += 1;
    }
    at.end();
    for (const event of next) await from([...events, event]);
  };
  await from([]);
  expect(Object.fromEntries(broken), "orders that break a rule").toEqual({});
  return { tried, prepared };
}

const LENGTH = 5;

it.each([
  ["with cards on the stage", ["one", "two"]],
  ["on an empty stage", []],
])(
  `prepares only the card of the row rested on, in every order of ${LENGTH} events, %s`,
  async (_name, stack) => {
    const { tried, prepared } = await every(stack, LENGTH);
    expect(prepared, "sequences that prepared a put-aside card").toBeGreaterThan(1_000);
    console.log(`[bounded] ${tried} sequences, ${prepared} prepared a put-aside card`);
  },
  120_000,
);
