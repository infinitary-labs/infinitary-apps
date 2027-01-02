import type { Card, CardMessageWho } from "@shared/cards";
import { expect, test } from "vitest";
import {
  type CardSide,
  changedBehind,
  hasBack,
  newReplies,
  othersIn,
  threadHeard,
  turned,
} from "./cardSide";

/** Everything that can happen to an open card on a phone's screen. */
const EVENTS = [
  "line",
  "card",
  "send",
  "refused send",
  "reply",
  "app line",
  "sent elsewhere",
  "revision",
] as const;
type Event = (typeof EVENTS)[number];
const LONGEST = 6;

/** What a card starts from: the messages it was read with, and whether it has a back without any. */
type Start = { read: CardMessageWho[]; masked: boolean };
const STARTS: Start[] = [
  { read: [], masked: false },
  { read: [], masked: true },
  { read: ["captain", "crewmate", "crewmate"], masked: false },
];
const KEEP = JSON.stringify({ fields: [{ id: "key", name: "Key" }] });
const MASKED = {
  author: "host",
  actions: [{ id: "keep", effect: { kind: "host", op: "secrets-keep", arg: KEEP } }],
} as unknown as Card;
const PLAIN = { author: "crewmate", actions: [] } as unknown as Card;
/** Whether each card has a back at every length its thread can reach, asked once. */
const backAt = (card: Card) =>
  Array.from({ length: LONGEST + 4 }, (_, messages) => hasBack(card, messages));
const BACKS = { masked: backAt(MASKED), plain: backAt(PLAIN) };

/** Every order of events of every length up to `longest`. */
function* orders(longest: number): Generator<Event[]> {
  let last: Event[][] = [[]];
  for (let length = 1; length <= longest; length += 1) {
    last = last.flatMap((order) => EVENTS.map((event) => [...order, event]));
    yield* last;
  }
}

/** What the card says after an order of events, as the window runs them. */
function run(order: readonly Event[], { read, masked }: Start) {
  const thread = [...read];
  const has = () => BACKS[masked ? "masked" : "plain"][thread.length] === true;
  let offer = 1;
  let side: CardSide | undefined = threadHeard(undefined, undefined, othersIn(lines(thread)));
  const moves = (move: () => void) => {
    const before = othersIn(lines(thread));
    move();
    side = threadHeard(side, before, othersIn(lines(thread)), has());
  };
  const joins = (who: CardMessageWho) => moves(() => thread.push(who));
  const turn = (back: boolean) => {
    side = turned(side, back, othersIn(lines(thread)), `offer-${offer}`);
  };
  for (const event of order) {
    // With no back there is no line to press, and no Card.
    if (event === "line" || event === "card") {
      if (has()) turn(event === "line");
    } else if (event === "send" || event === "refused send") {
      joins("captain");
      turn(true);
      if (event === "refused send") moves(() => thread.pop());
    } else if (event === "reply") joins("crewmate");
    else if (event === "app line") joins("host");
    // The person's own reply from another of their windows, which turns no card here.
    else if (event === "sent elsewhere") joins("captain");
    else offer += 1;
  }
  return {
    back: side.back,
    fresh: newReplies(side, othersIn(lines(thread))),
    updated: changedBehind(side, `offer-${offer}`),
  };
}
const lines = (thread: readonly CardMessageWho[]) => thread.map((who) => ({ who }));

/**
 * What an order comes to: until a card has a back nothing turns it, and a
 * refused send leaves no trace; from then on it shows the back as the line does.
 */
function cameTo(order: readonly Event[], { read, masked }: Start): Event[] {
  const wrote = masked || read.length > 0 ? 0 : order.findIndex((event) => WRITES.has(event));
  return order.flatMap((event, at) => {
    const there = wrote >= 0 && at >= wrote;
    if (event === "refused send") return there ? ["line"] : [];
    return there || !TURNS.has(event) ? [event] : [];
  });
}

/** The same answer read straight off the order, by the rule's own words. */
function told(happened: readonly Event[], start: Start) {
  const order = cameTo(happened, start);
  const own = order.findLastIndex((event) => ["line", "card", "send"].includes(event));
  const back = own >= 0 && order[own] !== "card";
  // The back last showed until the person turned it away, or it never did.
  const shownUntil = order.findLastIndex(
    (event, at) =>
      event === "card" &&
      ["line", "send"].includes(order.slice(0, at).findLast((e) => TURNS.has(e)) ?? ""),
  );
  const came = order.slice(shownUntil + 1).filter((e) => e === "reply" || e === "app line").length;
  const turnedOver = order.slice(0, own + 1).lastIndexOf("card") + 1;
  const since = turnedOver + order.slice(turnedOver).findIndex((e) => TURNS.has(e));
  return {
    back,
    fresh: back ? 0 : came,
    updated: back && order.slice(since).includes("revision"),
  };
}
const TURNS = new Set<Event>(["line", "card", "send"]);
const WRITES = new Set<Event>(["send", "reply", "app line", "sent elsewhere"]);

test(`in every order of up to ${LONGEST} events, only the person's own act turns a card, or a refusal that empties its back, and the line counts what came since its back last showed`, () => {
  let checked = 0;
  for (const start of STARTS)
    for (const order of orders(LONGEST)) {
      const said = run(order, start);
      const rule = told(order, start);
      if (JSON.stringify(said) !== JSON.stringify(rule))
        expect({ start, order, ...said }).toEqual({ start, order, ...rule });
      checked += 1;
    }
  expect(checked).toBe(
    STARTS.length * [1, 2, 3, 4, 5, 6].reduce((sum, n) => sum + EVENTS.length ** n, 0),
  );
});
