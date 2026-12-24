/**
 * The policy notices' two state machines, every short input (#2559): what a
 * start tells, and which waiting copies it clears.
 */

import { describe, expect, it } from "vitest";
import type { InboxRow } from "../storage/inboxStore";
import { repeatedNotices, sweepRow, sweepStart, type Telling, tell } from "./policyNotices";

/** Every list of up to `length` entries drawn from `from`. */
function lists<T>(from: readonly T[], length: number): T[][] {
  if (length === 0) return [[]];
  const shorter = lists(from, length - 1);
  return [
    ...shorter,
    ...shorter
      .filter((list) => list.length === length - 1)
      .flatMap((list) => from.map((entry) => [...list, entry])),
  ];
}

describe("telling a policy revision", () => {
  it("queues one notice per edit, and one in all when only starts happen", () => {
    for (const events of lists(["edit", "start"] as const, 7)) {
      let state: Telling = "untold";
      let queued = 0;
      for (const event of events) {
        const step = tell(state, event);
        if (step.queue) queued++;
        state = step.next;
      }
      const edits = events.filter((event) => event === "edit").length;
      expect(queued).toBe(edits + (events[0] === "start" ? 1 : 0));
    }
  });
});

describe("sweeping a lane's repeated notices", () => {
  it("keeps every other row and the newest of each notice, in order", () => {
    for (const lane of lists(["a", "b", null], 7)) {
      let kept = sweepStart;
      const left = lane.flatMap((row, at) => {
        const step = sweepRow(kept, row);
        kept = step.next;
        return step.withdraw ? [] : [at];
      });
      expect(left).toEqual(
        lane.flatMap((row, at) => (row === null || lane.indexOf(row) === at ? [at] : [])),
      );
    }
  });

  it("never takes a notice carrying any delivery mark", () => {
    const untried = {
      facts: { kind: "task-policies-changed" },
      deliveredAt: null,
      attempts: 0,
      lastAttemptAt: null,
      escalatedAt: null,
      failures: 0,
      failingSince: null,
      nextAttemptAt: null,
      cuts: 0,
      refusals: 0,
      stuckAt: null,
      crashes: 0,
      stuckCrashes: null,
    };
    const lane = (marks: object) =>
      [
        { ...untried, ...marks, id: 1 },
        { ...untried, id: 2 },
      ] as unknown as InboxRow[];
    expect(repeatedNotices(lane({}))).toEqual([1]);
    for (const mark of Object.keys(untried).filter((key) => key !== "facts"))
      expect(repeatedNotices(lane({ [mark]: 1 })), mark).toEqual([]);
  });
});
