import type { Scenario } from "../mockProvider";

export const CLOSE_FEEDBACK = "Finish the feedback report now";
export const FEEDBACK_URL = "https://github.com/infinitary-labs/infinitary-apps/issues/491";
export const FEEDBACK_SENTENCE = `Published the feedback report at ${FEEDBACK_URL}.`;

/**
 * The first mate finishes the feedback task, naming its issue by full address (#492). With
 * commands on, the mock serves the call as the settle command naming the captain's message,
 * which the host asks for when the task's own crewmate reported in the same turn.
 */
export const closingNoteLink: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    if (!latestUserTail.includes(CLOSE_FEEDBACK)) return undefined;
    return {
      calls: [
        {
          name: "settle_task",
          args: {
            task_id: "feedback",
            mode: "done",
            why: "finished",
            evidence: `Published at ${FEEDBACK_URL}`,
            closing_sentence: FEEDBACK_SENTENCE,
          },
        },
      ],
    };
  };
