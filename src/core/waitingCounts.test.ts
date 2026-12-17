import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { waitingCountsOf, waitingTitle } from "./waitingCounts";

/**
 * The captain's ask: from the MacBook's notch, see how many decisions wait
 * (a merge being one) and, separately, how many notes. A card with no
 * buttons is a note; minimized, ended and author-awaited cards do not wait.
 */

type Waiting = Parameters<typeof waitingCountsOf>[0][number];

const button = { id: "go", label: "Go" };
const merge = { id: "merge", label: "Merge", effect: { kind: "merge", after: "close" } };

function card(over: Partial<Card>): Waiting {
  return { actions: [], ...over } as Waiting;
}

describe("waitingCountsOf", () => {
  it("counts choices and merges as decisions and buttonless cards as notes", () => {
    const cards = [
      card({ actions: [button, { id: "no", label: "No" }] }),
      card({ actions: [merge] as Card["actions"] }),
      card({}),
      card({}),
      card({}),
    ];
    expect(waitingCountsOf(cards)).toEqual({ decisions: 2, notes: 3 });
  });

  it("leaves out minimized, ended and author-awaited cards", () => {
    const cards = [
      card({ actions: [button], minimized: true }),
      card({ ended: { at: 1 } as Card["ended"] }),
      card({ actions: [button], awaiting: "author" as Card["awaiting"] }),
      card({ actions: [button] }),
    ];
    expect(waitingCountsOf(cards)).toEqual({ decisions: 1, notes: 0 });
  });

  it("counts nothing for an empty stack", () => {
    expect(waitingCountsOf([])).toEqual({ decisions: 0, notes: 0 });
  });
});

describe("waitingTitle", () => {
  it("writes decisions first and notes second", () => {
    expect(waitingTitle({ decisions: 2, notes: 5 })).toBe("◆ 2  ✎ 5");
  });
});
