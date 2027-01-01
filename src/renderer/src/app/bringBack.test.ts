import type { Card } from "@shared/cards";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listRests, type OpenRecord, stackEntry, stackOf } from "./stack";
import { useShellStore } from "./store";
import { card, DECIDE, resetShell, settle, throughDoor } from "./storeTestKit";

// The ask for visible buttons that bring cards put aside back, one or all of them, and what
// docs/renderer.md ("Bringing cards back") says of them: the cards return to their places among the
// open ones, the rest stay aside, and the entry being read stays in front, even beside a card whose
// author asked that it hold its place, since that claim is for its arrival.

const state = () => useShellStore.getState();
const ids = (entries: readonly { id: string }[]) => entries.map((entry) => entry.id);
const ready = (id: string, overrides: Partial<Card> = {}) =>
  card({ id, status: "ready", actions: DECIDE, ...overrides });

/** What the home holds; its own list lands in the window only when a test sends it. */
let home: Card[] = [];

const reset = () => {
  vi.unstubAllGlobals();
  resetShell();
  vi.stubGlobal("window", {
    infinitary: throughDoor({
      cards: {
        minimize: async (id: string, aside: boolean) => {
          home = home.map((item) =>
            item.id === id ? { ...item, minimized: aside || undefined } : item,
          );
          return { ok: true as const };
        },
        list: async () => home,
      },
    }),
  });
};
beforeEach(reset);
afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});

const RECORD: OpenRecord = { taskId: "task-1" };
const MOST_CARDS = 4;
const KINDS: Partial<Card>[] = [{}, { minimized: true }, { minimized: true, holdsPlace: true }];
const VIEWS = [
  { cardView: "stack", listOpen: false },
  { cardView: "list", listOpen: false },
  { cardView: "list", listOpen: true },
] as const;

/** Every list of up to `most` kinds, which is every order of them. */
function* kindLists(most: number): Generator<Partial<Card>[]> {
  yield [];
  if (most > 0)
    for (const rest of kindLists(most - 1)) for (const kind of KINDS) yield [kind, ...rest];
}

// Bounded check, on the window's real store: every list of up to four cards, each open, put aside,
// or put aside and holding its place; with and without a task's record in front; in each view, one
// at a time and side by side; each entry in turn the one being read; each card brought back alone,
// and all at once. Not reached: five cards or more, a project focus, an empty stage (below).
it("brings one card or every card back to its place, with the entry being read still in front", async () => {
  let cases = 0;
  for (const kinds of kindLists(MOST_CARDS)) {
    // Worked out from the kinds alone, so no list the window or the home holds can move it.
    const listed = kinds.map((kind, index) => ({ id: `card-${index}`, aside: !!kind.minimized }));
    const away = ids(listed.filter((item) => item.aside));
    const cards = () => kinds.map((kind, index) => ready(`card-${index}`, kind));
    for (const records of [[], [RECORD]]) {
      const reading = records.length + kinds.length - away.length;
      for (const view of VIEWS)
        for (const viewBand of [1, 2] as const)
          for (let cardIndex = 0; cardIndex < reading; cardIndex++)
            for (const back of away.length > 0 ? [...away.map((id) => [id]), away] : []) {
              const said = JSON.stringify({ kinds, records, view, viewBand, cardIndex, back });
              resetShell();
              home = cards();
              state().applyCards(cards());
              useShellStore.setState({ ...view, records, viewBand, cardIndex });
              const read = stackEntry(state())?.id;
              const rested = listRests(state());
              expect(read, said).toBeDefined();

              if (back === away) state().bringBackEveryCard();
              else state().returnCard(back[0] as string);
              // At once, and again when the home's own list lands.
              for (const lands of [false, true]) {
                if (lands) {
                  await settle();
                  state().applyCards(structuredClone(home));
                }
                const open = listed.filter((item) => !item.aside || back.includes(item.id));
                expect(ids(stackOf(state())).slice(records.length), said).toEqual(ids(open));
                expect(stackEntry(state())?.id, said).toBe(read);
                if (back !== away) expect(listRests(state()), said).toBe(rested);
              }
              expect(ids(home.filter((item) => item.minimized)), said).toEqual(
                away.filter((id) => !back.includes(id)),
              );
              cases++;
            }
    }
  }
  expect(cases).toBeGreaterThan(5_000);
});

it("shows a card that holds its place when its row is pressed, or when no card is in front", () => {
  const reading = [ready("reading"), ready("held", { minimized: true, holdsPlace: true })];
  state().applyCards(reading);
  useShellStore.setState({ cardView: "list", listOpen: true, viewBand: 2 });
  state().focusCard("held");
  expect(stackEntry(state())?.id).toBe("held");

  reset();
  state().applyCards([ready("other", { minimized: true }), ...reading.slice(1)]);
  state().bringBackEveryCard();
  expect(ids(stackOf(state()))).toEqual(["other", "held"]);
  expect(stackEntry(state())?.id).toBe("held");
});
