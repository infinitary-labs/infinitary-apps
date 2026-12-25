import { expect, it } from "vitest";
import { keysRead, LASTING_KEYS, problems, timelineReads } from "../scripts/timeline-readers";

/**
 * The captain's ask of Dec 25, 2026, after a line the app read back was
 * folded away on a long task (#1784): "check other hasNoteWith guards for the
 * same fault". A new reader must not bring that fault back unseen.
 */

const CONSTANTS = new Map([["NEW_KEY", "newFact"]]);

/** What the check says of today's readers and this one more. */
const withReader = (text: string) =>
  problems([...timelineReads(), ...keysRead("src/core/tasks/newReader.ts", text, CONSTANTS)]);

it("passes every reader the app has", () => {
  expect(problems(timelineReads())).toEqual([]);
});

it.each([
  [
    "a predicate over a timeline",
    `export function told(tasks, id) {
       return tasks.timeline(id).some((event) => event.data?.newFact === true);
     }`,
  ],
  [
    "a cast",
    `class Reader {
       last(id: string) {
         for (const event of this.tasks.timeline(id)) {
           const data = event.data as { newFact?: unknown } | null;
           if (data) return data;
         }
       }
     }`,
  ],
  [
    "a key a constant names",
    `export function factOf(event: TaskEvent) {
       return event.kind === "note" ? event.data?.[NEW_KEY] : undefined;
     }`,
  ],
])("fails when a new reader looks for a fact nothing keeps, through %s", (_how, text) => {
  expect(withReader(text)).toEqual([
    expect.stringMatching(/^src\/core\/tasks\/newReader\.ts:\d+: reads newFact back/),
  ]);
});

it("passes a new reader of a fact that is kept", () => {
  expect(
    withReader(`export function saved(tasks, id) {
      return tasks.timeline(id).findLast((event) => event.data?.saved);
    }`),
  ).toEqual([]);
});

it("fails a ledger entry no reader takes, and one naming a kind that folds", () => {
  const reads = timelineReads();
  expect(problems(reads, { ...LASTING_KEYS, unread: "status" })).toEqual([
    expect.stringContaining("LASTING_KEYS names unread"),
  ]);
  expect(problems(reads, { ...LASTING_KEYS, status: "ci" as never })).toEqual([
    expect.stringContaining("LASTING_KEYS says ci keeps status"),
  ]);
});
