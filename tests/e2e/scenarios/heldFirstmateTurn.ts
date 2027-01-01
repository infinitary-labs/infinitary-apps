import type { Scenario } from "../mockProvider";

/** A captain turn carrying these words stays open until the spec releases it. */
export const HELD_TURN_PROMPT_MARKER = "stay on this turn";

export const heldFirstmateTurn: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) =>
    isFirstmate &&
    wantsStream &&
    !hasToolResults &&
    latestUserTail.includes(HELD_TURN_PROMPT_MARKER)
      ? { threadHeld: [{ name: "crew_status", args: {} }] }
      : undefined;
