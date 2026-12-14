import type { Scenario } from "../mockProvider";

export const ACTIVE_PROJECT_MARKER = "keep building the website";

/** A crewmate steered with this phrase keeps working, so its project stays active. */
export const activeProjectTurn: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail }) =>
    !isFirstmate && wantsStream && latestUserTail.includes(ACTIVE_PROJECT_MARKER)
      ? { held: true }
      : undefined;
