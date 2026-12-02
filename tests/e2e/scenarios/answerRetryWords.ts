import { ANSWER_MISSING_OPENING } from "../../../src/core/orchestrator/captainWakes";
import type { Scenario, ScenarioRequest } from "../mockProvider";

export const ORIGINAL_QUESTION = "Which folder contains the release notes?";
export const ORIGINAL_ANSWER = "The files are in the release-notes folder.";

export const answerRetryWords: Scenario = Object.assign(
  () =>
    ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }: ScenarioRequest) => {
      if (!isFirstmate || !wantsStream || !latestUserTail.includes(ORIGINAL_QUESTION)) return;
      if (!latestUserTail.includes(ANSWER_MISSING_OPENING)) return { text: "" };
      if (hasToolResults) return { text: ORIGINAL_ANSWER };
      return { threadHeld: [{ name: "tasks" as const, args: {} }] };
    },
  { answersFirst: true as const },
);
