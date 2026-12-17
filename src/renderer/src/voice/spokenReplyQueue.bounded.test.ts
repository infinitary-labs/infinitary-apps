import { describe, expect, it } from "vitest";
import { SpokenReplyQueue } from "./spokenReplyQueue";

// INA-21 requires eligible routing and at-most-once automatic dispatch by identity.
describe("spoken reply routing across event orders", () => {
  it("never dispatches ineligible replies or dispatches one identity twice", () => {
    const actions = ["enable", "disable", "activate", "disconnect", "reply-a", "reply-b"] as const;
    type Action = (typeof actions)[number];
    const run = (steps: readonly Action[]) => {
      let eligible = false;
      let active = false;
      let incoming: string | undefined;
      const counts = new Map<string, number>();
      const queue = new SpokenReplyQueue(
        (text) => {
          expect(eligible, steps.join(" → ")).toBe(true);
          expect(active, steps.join(" → ")).toBe(true);
          expect(text).toBe(incoming);
          counts.set(text, (counts.get(text) ?? 0) + 1);
          expect(counts.get(text), steps.join(" → ")).toBe(1);
        },
        () => {},
      );
      for (const action of steps) {
        if (action === "enable") {
          eligible = true;
          queue.setEligibility(true);
        } else if (action === "disable") {
          eligible = false;
          active = false;
          queue.setEligibility(false);
        } else if (action === "disconnect") {
          eligible = false;
          active = false;
          queue.disconnect();
        } else if (action === "activate") {
          active = eligible;
          queue.activate("ask-1");
        } else {
          incoming = action;
          queue.receive({ id: action, askId: "ask-1", text: action });
          incoming = undefined;
        }
      }
    };
    const walk = (steps: Action[], remaining: number): void => {
      if (!remaining) {
        run(steps);
        return;
      }
      for (const action of actions) walk([...steps, action], remaining - 1);
    };
    walk([], 5);
  });
});
