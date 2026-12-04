import type { Scenario } from "../mockProvider";

export const CLOSE_FEEDBACK = "Finish the feedback report now";
export const CLOSE_HELD = "Finish the replacement and carry on the earlier report";
export const CLOSE_MALFORMED = "Finish the feedback despite a malformed reference";
export const CLOSE_RELEASED = "Close the released feedback report";
export const CLOSE_UNSAFE_ADDRESS = "Finish the feedback with a rejected address";
export const FEEDBACK_SENTENCE = "Published feedback in issue #491.";
export const REJECTED_ADDRESS_SENTENCE = "Read https://example.com for the report.";
export const FEEDBACK_URL = "https://github.com/infinitary-labs/infinitary-apps/issues/491";

export const closingNoteLink: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    const held = latestUserTail.includes(CLOSE_HELD);
    const malformed = latestUserTail.includes(CLOSE_MALFORMED);
    const released = latestUserTail.includes(CLOSE_RELEASED);
    const unsafeAddress = latestUserTail.includes(CLOSE_UNSAFE_ADDRESS);
    if (
      !held &&
      !malformed &&
      !released &&
      !unsafeAddress &&
      !latestUserTail.includes(CLOSE_FEEDBACK)
    )
      return undefined;
    return {
      calls: [
        {
          name: "settle_task",
          args: {
            task_id: "feedback",
            mode: "done",
            why: released ? "released" : "finished",
            evidence: `Published at ${FEEDBACK_URL}`,
            closing_sentence: unsafeAddress ? REJECTED_ADDRESS_SENTENCE : FEEDBACK_SENTENCE,
            closing_links: unsafeAddress
              ? [{ label: "https://example.com", url: "javascript:alert(1)" }]
              : malformed
                ? [null, { label: "#491", url: 491 }]
                : [{ label: "#491", url: FEEDBACK_URL }],
          },
        },
        ...(held
          ? [
              {
                name: "settle_task" as const,
                args: {
                  task_id: "old-feedback",
                  mode: "done" as const,
                  why: "carried_on" as const,
                  carried_by: "feedback",
                },
              },
            ]
          : []),
      ],
    };
  };
