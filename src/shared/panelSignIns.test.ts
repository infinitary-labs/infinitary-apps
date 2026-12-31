import { describe, expect, it } from "vitest";
import { panelNamed, panelNamedParts, panelNamer } from "./panelSignIns";

/**
 * The ask: a line a panel reads never holds a Claude account's sign-in
 * email, while a line naming anyone else's address says it as written.
 */
const namer = panelNamer([
  { signIn: "sam@example.com", name: "Account 1" },
  { signIn: "sam@work.example.org", name: "Account 2" },
]);

describe("panelNamer", () => {
  it("writes a sign-in as its account's name, whatever its letter case or the punctuation after it", () => {
    expect(namer("Your first mate is answering again on sam@example.com.")).toBe(
      "Your first mate is answering again on Account 1.",
    );
    expect(namer("Captain: forward it to Sam@Example.com, then sam@work.example.org")).toBe(
      "Captain: forward it to Account 1, then Account 2",
    );
  });

  it("leaves an address that only holds a sign-in as written", () => {
    for (const line of [
      "Captain: send it to jsam@example.com",
      "Captain: send it to sam@example.com.au",
      "Captain: send it to sam@example.community",
      "Captain: send it to team.sam@example.com",
    ])
      expect(namer(line)).toBe(line);
  });
});

/**
 * The ask: a panel or a card that reads the feed or a task's record is never
 * handed a Claude sign-in email, wherever in the answer a string holds it,
 * a saved fact's fills included. A bounded check: every value two levels
 * up from these leaves, each level an array of up to two values, an object
 * with one field or a saved fact's shape with one fill, is named leaf by
 * leaf and keeps its shape.
 */
describe("panelNamed", () => {
  const NAMES = [
    { signIn: "sam@example.com", name: "Account 1" },
    { signIn: "sam@work.example.org", name: "Account 2" },
  ];
  const LEAVES: [unknown, unknown][] = [
    [
      "sam@example.com ran out of allowance, so this task moved by itself to the Claude account sam@work.example.org",
      "Account 1 ran out of allowance, so this task moved by itself to the Claude account Account 2",
    ],
    ["SAM@EXAMPLE.COM", "Account 1"],
    ["Captain: send it to jsam@example.com", "Captain: send it to jsam@example.com"],
    ["Started", "Started"],
    [1_795_000_000_000, 1_795_000_000_000],
    [null, null],
  ];
  type Pair = [unknown, unknown];
  const deeper = (below: readonly Pair[]): Pair[] => [
    ...LEAVES,
    [[], []],
    ...below.map(([x, named]): Pair => [[x], [named]]),
    ...below.flatMap(([x, xn]) =>
      below.map(
        ([y, yn]): Pair => [
          [x, y],
          [xn, yn],
        ],
      ),
    ),
    ...below.map(([x, named]): Pair => [{ text: x }, { text: named }]),
    ...below.flatMap(([x, xn]) =>
      below.map(
        ([y, yn]): Pair => [
          { m: x, a: { from: y } },
          { m: xn, a: { from: yn } },
        ],
      ),
    ),
  ];
  const CASES = deeper(deeper(LEAVES));

  it("names every string at any depth and keeps the rest, in every case up to the bound", () => {
    expect(CASES).toHaveLength(16_751);
    for (const [value, named] of CASES) expect(panelNamed(value, NAMES)).toEqual(named);
  });

  // Intent: INA-6 part fix-task-detail-bursts — copy-on-write avoids cloning
  // unchanged subtrees, and panelNamedParts yields over large payloads for inTurns.
  it("reuses unchanged objects and arrays copy-on-write and clones only changed paths", () => {
    const untouched = { id: "u1", tags: ["plain", "jsam@example.com"] };
    const clean = { events: [untouched, { id: "u2", text: "Started" }] };
    expect(panelNamed(clean, NAMES)).toBe(clean);

    const mixed = {
      untouched,
      changed: { text: "Moved from sam@example.com", keep: [1, 2, 3] },
    };
    const named = panelNamed(mixed, NAMES);
    expect(named).not.toBe(mixed);
    expect(named.untouched).toBe(untouched);
    expect(named.changed).not.toBe(mixed.changed);
    expect(named.changed.keep).toBe(mixed.changed.keep);
    expect(named.changed.text).toBe("Moved from Account 1");
  });

  it("yields during large traversals in panelNamedParts with identical output and reference sharing", () => {
    const untouched = { note: "nothing to rename" };
    const payload = {
      items: Array.from({ length: 400 }, (_, i) =>
        i === 350
          ? { id: i, text: "Switched to sam@work.example.org" }
          : { id: i, text: `step-${i}`, untouched },
      ),
    };
    const parts = panelNamedParts(payload, NAMES);
    let yields = 0;
    let step = parts.next();
    while (!step.done) {
      yields += 1;
      step = parts.next();
    }
    expect(yields).toBeGreaterThan(0);
    expect(step.value).toEqual(panelNamed(payload, NAMES));
    expect(step.value.items[350]?.text).toBe("Switched to Account 2");
    expect(step.value.items[0]).toBe(payload.items[0]);
  });
});
