import { describe, expect, it } from "vitest";
import { waitingCountsOf, waitingTitle } from "./waitingCounts";

// The notch design counts approvals with decisions but shows app requests as a separate dot.
type Waiting = Parameters<typeof waitingCountsOf>[0][number];
const approve = { id: "approve", label: "Approve" };
const createdAt = Date.parse("2026-12-17T09:30:00Z");
function card(over: Partial<Waiting>): Waiting {
  return { author: "firstmate", createdAt, actions: [], ...over };
}

describe("waitingCountsOf", () => {
  it("counts choices and merges as decisions and buttonless cards as notes", () => {
    const earlier = createdAt - 18 * 60_000;
    const cards = [
      card({ actions: [approve, { id: "cancel", label: "Cancel" }] }),
      card({
        createdAt: earlier,
        author: "crewmate",
        actions: [{ id: "merge", label: "Merge", effect: { kind: "merge", after: "close" } }],
      }),
      card({}),
      card({ author: "host", createdAt: createdAt - 60_000 }),
      card({ author: "crewmate" }),
      card({ author: "host", actions: [{ id: "signin", label: "Sign in" }] }),
    ];
    expect(waitingCountsOf(cards)).toEqual({
      decisions: 2,
      notes: 3,
      attention: 1,
      oldestDecision: earlier,
      oldestNote: createdAt - 60_000,
    });
  });

  it("leaves out minimized, ended and author-awaited cards", () => {
    const cards = [
      card({ actions: [approve], minimized: true }),
      card({ ended: { by: "firstmate", at: createdAt, line: "Your first mate ended this card." } }),
      card({ actions: [approve], awaiting: "close-out" }),
      card({ actions: [approve] }),
    ];
    expect(waitingCountsOf(cards)).toEqual({
      decisions: 1,
      notes: 0,
      attention: 0,
      oldestDecision: createdAt,
    });
  });

  it("counts nothing for an empty stack", () => {
    expect(waitingCountsOf([])).toEqual({ decisions: 0, notes: 0, attention: 0 });
  });
});

describe("waitingTitle", () => {
  it("writes decisions first and notes second", () => {
    expect(waitingTitle({ decisions: 2, notes: 5, attention: 0 })).toBe("◆ 2  ✎ 5");
  });
});
