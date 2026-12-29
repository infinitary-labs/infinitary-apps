import { cardShareable } from "@shared/cardLinks";
import { cardSchema } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { cardOfferConsents } from "./cardConsents";

const card = (actions: unknown[], afterMerge?: unknown[]) =>
  cardSchema.parse({
    id: "approval",
    author: "crewmate",
    priority: 1,
    title: "Choose how to continue",
    meta: "",
    body: "<p>Choose an action.</p>",
    actions,
    afterMerge,
    status: "ready",
    createdAt: 1,
  });

describe("issue 958 and the maintainer review: sensitive card actions", () => {
  it("does not describe the cost limit as having no approval", () => {
    const shown = card([
      {
        id: "allow-more",
        label: "Allow $5 more",
        effect: { kind: "host", op: "allow-cost", arg: "task" },
      },
      {
        id: "no-limit",
        label: "No limit for this task",
        effect: { kind: "host", op: "lift-cost-limit", arg: "task" },
      },
    ]);
    expect(cardOfferConsents(shown, undefined)).toBeUndefined();
    expect(cardShareable(shown, false)).toBe(false);
  });

  it("leaves merge approval unavailable with or without after-merge allowances", () => {
    const actions = [{ id: "merge", label: "Merge", effect: { kind: "merge", after: "close" } }];
    const plain = card(actions);
    const withSteps = card(actions, [
      { title: "Check the build", uses: "Use the test service for one build" },
      { title: "Update the documentation" },
    ]);
    expect(cardOfferConsents(plain, undefined)).toBeUndefined();
    expect(cardOfferConsents(withSteps, undefined)).toBeUndefined();
    expect(cardShareable(plain, false)).toBe(true);
    expect(cardShareable(withSteps, false)).toBe(true);
  });

  it("leaves send-for-review approval unavailable without changing sharing", () => {
    const shown = card([
      { id: "send-draft-round-1", label: "Send for review only", sendDraft: "round-1" },
      { id: "later", label: "Later" },
    ]);
    expect(cardOfferConsents(shown, undefined)).toBeUndefined();
    expect(cardShareable(shown, false)).toBe(true);
  });

  it("keeps an empty list for ordinary choices", () => {
    const shown = card([
      { id: "continue", label: "Continue" },
      { id: "later", label: "Later" },
    ]);
    expect(cardOfferConsents(shown, undefined)).toEqual([]);
    expect(cardShareable(shown, false)).toBe(true);
  });
});
