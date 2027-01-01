import { expect, it } from "vitest";
import { stepWait, UNDO_MS, type WaitCard, type WaitEvent, type WaitingPress } from "./pressWait";

// Intent: the project's own ask on issue #3258's button, once a press that closes a card waits for
// Undo: "All its notes wait the same 4 seconds together and go together when that wait ends. Undo
// brings every note back", and "two separate presses still send the first at once".
//
// 1. Each card of a press ends once: sent, brought back or dropped.
// 2. The cards of one press that are neither changed nor gone end in the same step, the same way.
// 3. None is sent before its 4 seconds are over, unless another card is pressed or the window goes.
// 4. Undo brings back every card that waits.
//
// Bounded check: every order of up to `STEPS` of the events below, over one press on three cards,
// one on two and one on a single card. What each step must do is worked out here from the rules,
// in seconds the time was not stopped. Not reached: an offer that changes more than once.

const STEPS = 5;
const card = (id: string): WaitCard => ({ id, lifecycle: `life-${id}`, offer: `offer-${id}` });
const ALL = ["a", "b", "c", "d"].map(card);
const pressed = (ids: string): WaitEvent => ({
  kind: "press",
  presses: [...ids].map((id) => ({ press: id, card: card(id) })),
  waits: true,
});

type Move = { name: string; event: WaitEvent; seconds?: number };
const MOVES: Move[] = [
  { name: "press a, b and c", event: pressed("abc") },
  { name: "press c and d", event: pressed("cd") },
  { name: "press a", event: pressed("a") },
  { name: "1 second", event: { kind: "time" }, seconds: 1 },
  { name: "3 seconds", event: { kind: "time" }, seconds: 3 },
  { name: "Undo", event: { kind: "undo" } },
  { name: "on Undo", event: { kind: "rest", on: true } },
  { name: "off Undo", event: { kind: "rest", on: false } },
  {
    name: "b changed",
    event: {
      kind: "cards",
      cards: ALL.map((one) => (one.id === "b" ? { ...one, offer: "new" } : one)),
    },
  },
  { name: "c closed", event: { kind: "cards", cards: ALL.filter(({ id }) => id !== "c") } },
  { name: "link lost", event: { kind: "unreachable" } },
  { name: "window closes", event: { kind: "leave" } },
];

/** What waits by the rules: its cards, the seconds counted and whether they stand still. */
type Rule = { cards: string; counted: number; still: boolean } | null;

function byTheRules(rule: Rule, { name, seconds }: Move): { rule: Rule; does: string } {
  const press = name.startsWith("press ") ? name.replace(/press |, | and /g, "") : undefined;
  if (press) {
    const fresh = [...press].filter((id) => !rule?.cards.includes(id)).join("");
    if (!fresh) return { rule, does: "" };
    return {
      rule: { cards: fresh, counted: 0, still: false },
      does: rule ? `send ${rule.cards}` : "",
    };
  }
  if (!rule) return { rule, does: "" };
  const all = (how: string) => ({ rule: null, does: `${how} ${rule.cards}` });
  if (name === "Undo") return all("back");
  if (name === "link lost") return all("drop");
  if (name === "window closes") return all("send");
  if (name === "on Undo" || name === "off Undo")
    return { rule: { ...rule, still: name === "on Undo" }, does: "" };
  if (seconds) {
    const counted = rule.still ? rule.counted : rule.counted + seconds;
    return counted * 1_000 >= UNDO_MS ? all("send") : { rule: { ...rule, counted }, does: "" };
  }
  const gone = name.charAt(0);
  if (!rule.cards.includes(gone)) return { rule, does: "" };
  const cards = rule.cards.replace(gone, "");
  return { rule: cards ? { ...rule, cards } : null, does: `drop ${gone}` };
}

it("ends every card of a press once, and those of one press together, in every order", () => {
  let orders = 0;
  const wrong: string[] = [];
  const explore = (waiting: WaitingPress | null, rule: Rule, now: number, path: string[]) => {
    if (path.length === STEPS) {
      orders += 1;
      return;
    }
    for (const move of MOVES) {
      const at = now + (move.seconds ?? 0) * 1_000;
      const next = stepWait(waiting, move.event, at);
      const said = next.out.map((one) => one.do);
      const does =
        next.out.length > 0
          ? `${[...new Set(said)].join("+")} ${next.out.map(({ press }) => press).join("")}`
          : "";
      const must = byTheRules(rule, move);
      const still = next.waiting?.presses.map(({ press }) => press).join("") ?? "";
      if (does !== must.does || still !== (must.rule?.cards ?? ""))
        wrong.push(
          `${[...path, move.name].join(", ")}: ${does || "nothing"}, not ${must.does || "nothing"}`,
        );
      else explore(next.waiting, must.rule, at, [...path, move.name]);
    }
  };
  explore(null, null, 1_000, []);
  expect(wrong.slice(0, 5)).toEqual([]);
  expect(orders).toBe(MOVES.length ** STEPS);
});
