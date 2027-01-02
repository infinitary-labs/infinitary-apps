import {
  DEFAULT_DECISIONS,
  type DecisionsView,
  decisionsSetRequestSchema,
  decisionsViewSchema,
} from "@shared/decisions";
import { expect, it } from "vitest";
import { DECISION_DRAWS } from "./modelPresses";

it("draws a pressed Gemini version where the home keeps it, so the next press is one the home takes", () => {
  const view: DecisionsView = {
    settings: DEFAULT_DECISIONS,
    geminiModel: "gemini-decision-1",
    stateVersion: 1,
    natives: [],
  };
  const drawn = DECISION_DRAWS.settings({
    ...view.settings,
    answerer: { kind: "native", id: "gemini" },
    geminiModel: "gemini-decision-2",
  })(view);

  expect(drawn.geminiModel).toBe("gemini-decision-2");
  expect(decisionsViewSchema.safeParse(drawn).success).toBe(true);

  const next = { ...drawn.settings, answerer: DEFAULT_DECISIONS.answerer };
  expect(decisionsSetRequestSchema.safeParse(next).success).toBe(true);
  expect(DECISION_DRAWS.settings(next)(drawn).geminiModel).toBe("gemini-decision-2");
});
