import { expect, it } from "vitest";
import { LinePages, type LinesView } from "../ios/Infinitary/CardRuntime/linePages";
import type { ChangeFileLines } from "../src/shared/changeLines";

/** What an ask meets before its answer comes: a dropped connection, or a version that cannot be read for now. */
const TROUBLES = [[], ["drops"], ["away"], ["drops", "away"]] as const;
type Trouble = "drops" | "away";

/** Every way to hand out `count` lines in answers of one line or more. */
function splits(count: number): number[][] {
  if (count === 0) return [[]];
  return Array.from({ length: count }, (_, first) => first + 1).flatMap((first) =>
    splits(count - first).map((rest) => [first, ...rest]),
  );
}

/** Every trouble each of `asks` asks can meet. */
function troubles(asks: number): Trouble[][][] {
  if (asks === 0) return [[]];
  return troubles(asks - 1).flatMap((rest) => TROUBLES.map((one) => [[...one], ...rest]));
}

/** The line numbers a view draws, in the order it draws them. */
const drawn = (view: LinesView | undefined) =>
  (view?.pages ?? []).flat().flatMap((hunk) => hunk.lines.map((line) => Number(line.text)));

const upTo = (count: number) => Array.from({ length: count }, (_, line) => line + 1);

/** A file whose computer meets the troubles given, then answers; `asked` holds each ask until it is let go. */
function fileOf(split: number[], met: Trouble[][]) {
  const starts = split.map((_, place) => split.slice(0, place).reduce((all, one) => all + one, 0));
  const left = met.map((each) => [...each]);
  const waiting: (() => void)[] = [];
  let asks = 0;
  const ask = (from: number) =>
    new Promise<ChangeFileLines>((answer, refuse) => {
      asks += 1;
      waiting.push(() => {
        // A file with no lines still has one answer.
        const place = Math.max(starts.indexOf(from), 0);
        const trouble = left[place]?.shift();
        if (trouble === "drops") return refuse(new Error("The connection dropped"));
        if (trouble === "away") return answer({ state: "unavailable", computer: "Studio Mac" });
        const count = split[place] ?? 0;
        const lines = upTo(count).map((line) => ({
          kind: "added" as const,
          text: `${from + line}`,
        }));
        const end = from + count;
        const more = place + 1 < split.length;
        answer({
          state: "ready",
          hunks: count > 0 ? [{ before: 0, after: from + 1, lines }] : [],
          next: more ? end : null,
        });
      });
    });
  const settle = async () => {
    waiting.shift()?.();
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
  };
  return { ask, settle, waiting, asks: () => asks };
}

// Formal verification, a bounded check: whatever way a file's lines are split into answers, and whichever asks fail and
// are tried again, the page draws each line of the file it shows once and in order, and never another file's. Tried: files
// of up to five lines, every split into answers, every ask failing or unavailable up to once each before it answers, a
// second press while an ask is under way, and another file opened at every point of the reading.
it("draws each line of the opened file once and in order, however its answers come", async () => {
  let cases = 0;
  for (let count = 0; count <= 5; count += 1)
    for (const split of splits(count))
      for (const met of troubles(Math.max(split.length, 1))) {
        const steps = Math.max(split.length, 1) + met.flat().length;
        // Another file is opened before the step `left`, or never.
        for (let left = 1; left <= steps + 1; left += 1) {
          cases += 1;
          const why = `${JSON.stringify(split)} meeting ${JSON.stringify(met)}, left at ${left}`;
          const file = fileOf(split, met);
          let view: LinesView | undefined;
          let views = 0;
          const pages = new LinePages(file.ask, (shown) => {
            view = shown;
            views += 1;
            expect(drawn(shown), why).toEqual(upTo(drawn(shown).length));
          });
          for (let step = 1; step < left; step += 1) {
            void pages.read();
            void pages.read();
            expect(file.waiting, why).toHaveLength(1);
            expect(view?.standing, why).toBe("reading");
            await file.settle();
          }
          if (left > steps) {
            expect(drawn(view), why).toEqual(upTo(count));
            expect([view?.next, view?.standing], why).toEqual([null, null]);
            await pages.read();
            expect(file.asks(), why).toBe(steps);
            continue;
          }
          void pages.read();
          const before = views;
          pages.close();
          await file.settle();
          await pages.read();
          expect(views, `${why}: a closed file drew again`).toBe(before);
        }
      }
  console.info(`${cases} cases`);
  expect(cases).toBeGreaterThan(10_000);
});
