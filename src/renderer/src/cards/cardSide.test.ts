import type { CardMessageWho } from "@shared/cards";
import { expect, test } from "vitest";
import {
  type CardSide,
  changedBehind,
  newReplies,
  othersIn,
  threadHeard,
  turned,
} from "./cardSide";

/** Everything that can happen to an open card on a phone's screen. */
const EVENTS = ["line", "card", "send", "reply", "app line", "sent elsewhere", "revision"] as const;
type Event = (typeof EVENTS)[number];
const LONGEST = 6;

/** Every order of events of every length up to `longest`. */
function* orders(longest: number): Generator<Event[]> {
  let last: Event[][] = [[]];
  for (let length = 1; length <= longest; length += 1) {
    last = last.flatMap((order) => EVENTS.map((event) => [...order, event]));
    yield* last;
  }
}

/** What the card says after an order of events, as the window runs them. */
function run(order: readonly Event[], read: CardMessageWho[]) {
  const thread = [...read];
  let offer = 1;
  let side: CardSide | undefined = threadHeard(undefined, undefined, othersIn(lines(thread)));
  const joins = (who: CardMessageWho) => {
    const before = othersIn(lines(thread));
    thread.push(who);
    side = threadHeard(side, before, othersIn(lines(thread)));
  };
  const turn = (back: boolean) => {
    side = turned(side, back, othersIn(lines(thread)), `offer-${offer}`);
  };
  for (const event of order) {
    if (event === "line") turn(true);
    else if (event === "card") turn(false);
    else if (event === "send") {
      joins("captain");
      turn(true);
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

/** The same answer read straight off the order, by the rule's own words. */
function told(order: readonly Event[]) {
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

test(`in every order of up to ${LONGEST} events, only the person's own act turns a card, and the line counts what came since its back last showed`, () => {
  let checked = 0;
  for (const read of [[], ["captain", "crewmate", "crewmate"]] as CardMessageWho[][])
    for (const order of orders(LONGEST)) {
      const said = run(order, read);
      const rule = told(order);
      if (JSON.stringify(said) !== JSON.stringify(rule))
        expect({ read, order, ...said }).toEqual({ read, order, ...rule });
      checked += 1;
    }
  expect(checked).toBe(2 * [1, 2, 3, 4, 5, 6].reduce((sum, n) => sum + EVENTS.length ** n, 0));
});
