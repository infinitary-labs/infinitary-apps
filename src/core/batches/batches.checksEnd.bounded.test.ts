import type { BatchChange, BatchRecord } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { failed, passed, REPO, running, setup } from "../../../tests/helpers/batchesHarness";
import type { ForgeCheck } from "../forge";
import { type ChecksEnd, holdForChecks } from "./checksEnd";

// Intent: batch #4073 sat ready for 51 minutes because the end of its checks only updated the
// record. The rules, in plain words:
// 1. A held batch's repair hears that its checks ended exactly once for each end: at a whole
//    reading with no check running, when a check ran or came to another result since the last
//    time it heard, and never while one runs or the reading stopped part way.
// 2. What it hears names every check that failed at that reading, and every one that failed
//    there earlier and passed since.
// 3. Hearing it releases nothing: the batch merges only when a whole reading shows every check
//    passed.
//
// Bounded check: every sequence of up to `STEPS` readings of two checks on the real step
// (`holdForChecks`), for a batch that stays held whatever they read, and every sequence of up to
// `PASSES` on the real `Batches` over its saved record and stand-in host, where a reading with
// no failed check ends the hold. Each check reads running, failed or passed; a reading cut short
// lists only the first.

const STEPS = 5;
const PASSES = 3;

type Reading = { items: ForgeCheck[]; whole: boolean };
const STATES = [running, failed, passed];
const READINGS: Reading[] = STATES.flatMap((a) => [
  ...STATES.map((b) => ({ items: [a("A"), b("B")], whole: true })),
  { items: [a("A")], whole: false },
]);

const named = (items: readonly ForgeCheck[], state: string) =>
  items.filter((item) => item.state === state).map((item) => item.name);

/** The readings that hold the batch, by a failed check. */
const HOLDING = READINGS.filter(({ items }) => named(items, "failure").length > 0);

/** What the rules say of the last of `seen`, the readings since the hold began, `told` the place of the last end heard. */
function heard(seen: readonly Reading[], told: number | undefined) {
  const last = seen.at(-1) as Reading;
  if (!last.whole || named(last.items, "pending").length) return undefined;
  const results = ({ items }: Reading) => items.map((item) => item.state).join();
  const ran = seen.slice((told ?? -1) + 1).some(({ items }) => named(items, "pending").length);
  if (told !== undefined && !ran && results(seen[told] as Reading) === results(last))
    return undefined;
  const earlier = new Set(seen.flatMap(({ items }) => named(items, "failure")));
  return {
    failed: named(last.items, "failure"),
    recovered: named(last.items, "success").filter((name) => earlier.has(name)),
  };
}

const said = (end: ChecksEnd | undefined) =>
  end && {
    failed: end.failed.map((check) => check.name),
    recovered: end.recovered.toSorted(),
  };
const words = (readings: readonly Reading[]) =>
  readings
    .map(({ items, whole }) => `${items.map((i) => i.state).join("+")}${whole ? "" : " cut"}`)
    .join(" > ");

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "fm/task-parser",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};
const EXPORT: BatchChange = {
  taskId: "t-export",
  branch: "fm/task-export",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  title: "feat(export): add a CSV export",
  body: "- A report exports as CSV.",
  at: 2_000,
};

describe("the end of a held batch's checks, in every order of readings", () => {
  it("is heard once for each end while the batch stays held", async () => {
    const home = setup();
    home.approve(PARSER);
    home.approve(EXPORT);
    await home.pass();
    const broken: string[] = [];
    let cases = 0;
    let ends = 0;
    const walk = (record: BatchRecord, seen: Reading[], told: number | undefined) => {
      if (seen.length === STEPS) return;
      for (const reading of seen.length ? READINGS : HOLDING) {
        const now = [...seen, reading];
        cases += 1;
        const { items, whole: complete } = reading;
        const step = holdForChecks(record, items, { items, complete }, now.length);
        const expected = heard(now, told);
        if (JSON.stringify(said(step.end)) !== JSON.stringify(expected))
          broken.push(
            `${words(now)}: ${JSON.stringify(said(step.end))}, not ${JSON.stringify(expected)}`,
          );
        if (expected) ends += 1;
        walk(step.record, now, expected ? now.length - 1 : told);
      }
    };
    walk(home.record(), [], undefined);
    expect(broken.slice(0, 5)).toEqual([]);
    // 6 of the 12 readings hold it, and any of the 12 follows each.
    expect(cases).toBe(6 * (1 + 12 + 12 ** 2 + 12 ** 3 + 12 ** 4));
    expect(ends).toBeGreaterThan(0);
  });

  it.each(HOLDING.map((first) => ({ name: words([first]), first })))(
    "is heard on the batch's own passes after $name, and merges nothing a failed check holds",
    async ({ first }) => {
      const broken: string[] = [];
      let cases = 0;
      const play = async (sequence: readonly Reading[]) => {
        cases += 1;
        const home = setup();
        home.approve(PARSER);
        home.approve(EXPORT);
        await home.pass();
        home.host.ready("clean");
        const { head } = home.open();
        let seen: Reading[] = [];
        let told: number | undefined;
        for (const reading of sequence) {
          home.heard.checksEnded.length = 0;
          home.host.checks.set(head, reading.items);
          home.host.checksProblem = reading.whole ? undefined : "GitHub answered 502";
          await home.pass();
          // With no failed check read, the hold ends; the next failed one holds it anew.
          const red = named(reading.items, "failure").length > 0;
          if (!red) told = undefined;
          seen = red ? [...seen, reading] : [];
          const expected = red ? heard(seen, told) : undefined;
          if (expected) told = seen.length - 1;
          const got = home.heard.checksEnded.map(said);
          if (JSON.stringify(got) !== JSON.stringify(expected ? [expected] : []))
            broken.push(`${words(sequence)}: heard ${JSON.stringify(got)}`);
          const green = reading.whole && named(reading.items, "success").length === 2;
          if (home.host.merges.length > 0 !== green) broken.push(`${words(sequence)}: merged`);
          const hold = home.batches.record(REPO).open?.hold;
          if (red && (hold?.head !== head || hold.reason !== "checks"))
            broken.push(`${words(sequence)}: no longer held`);
          if (green) return;
        }
      };
      const all = (length: number): Reading[][] =>
        length === 0
          ? [[]]
          : all(length - 1).flatMap((before) => READINGS.map((reading) => [...before, reading]));
      for (const rest of all(PASSES - 1)) await play([first, ...rest]);
      expect(broken.slice(0, 5)).toEqual([]);
      expect(cases).toBe(12 ** (PASSES - 1));
    },
  );
});
