import type { WaitingCounts } from "@core/waitingCounts";
import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { notchReadout } from "./notchReadout";
import { WaitingCards } from "./waitingCards";

// The approved hover line explains the current stack, not a previous host's late snapshot.
const now = Date.parse("2026-12-17T09:30:00Z");
const note: Card = {
  id: "review-notes",
  author: "firstmate",
  priority: 30,
  title: "Review notes",
  meta: "first mate",
  body: "<p>The local checks passed.</p>",
  actions: [],
  status: "ready",
  createdAt: now - 6 * 60_000,
};
const decision: Card = {
  ...note,
  id: "review",
  title: "Approve the change?",
  createdAt: now - 18 * 60_000,
  actions: [
    { id: "approve", label: "Approve" },
    { id: "decline", label: "Decline" },
  ],
};
const attention: Card = {
  ...note,
  author: "host",
  id: "sign-in",
  title: "Sign in",
  actions: [{ id: "open", label: "Sign in" }],
};

describe("WaitingCards", () => {
  it("tells the indicator the counts of each broadcast and puts Attention ahead of ages", () => {
    const told: WaitingCounts[] = [];
    const stack = new WaitingCards((counts) => told.push(counts));
    stack.observe([decision, note, { ...note, id: "checks", title: "Checks passed" }]);
    stack.observe([attention, decision, note]);
    stack.observe([note]);
    expect(told[0]).toEqual({
      decisions: 1,
      notes: 2,
      attention: 0,
      oldestDecision: decision.createdAt,
      oldestNote: note.createdAt,
    });
    expect(
      told.map((counts) => {
        const { label, value } = notchReadout(counts, now);
        return [label, value];
      }),
    ).toEqual([
      ["Oldest decision", "18m"],
      ["Attention", "1"],
      ["Oldest note", "6m"],
    ]);
  });

  it("shows the restored stack but never lets a late list replace a newer push", async () => {
    const told: WaitingCounts[] = [];
    const stack = new WaitingCards((counts) => told.push(counts));
    await stack.seed(async () => [decision]);
    expect(told.at(-1)?.decisions).toBe(1);
    const loading = stack.seed(async () => [decision]);
    expect(told.at(-1)?.decisions).toBe(0);
    stack.observe([note]);
    await loading;
    expect(told.at(-1)).toEqual({
      decisions: 0,
      notes: 1,
      attention: 0,
      oldestNote: note.createdAt,
    });
  });
});
