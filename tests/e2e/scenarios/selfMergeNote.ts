import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { type ChatRequest, calledTool, messageText, toolResults } from "../providerRequest";
import { preparedRevision, prepareMockStory } from "./changeStory";

/**
 * INF-1219 direction A: a crewmate on a task that merges on its own. Its
 * brief carries this marker; it commits, sends its branch up, prepares and
 * opens a saved story, reads its checks, and on green shows that story on
 * its merge card, as any task does (INF-2744), and reports. The app merges
 * from that card; nothing asks the first mate to.
 */
export const SELF_MERGE_NOTE_PROMPT_MARKER = "open the meter fix to merge on its own";
/** Beside the marker: a question of the crewmate's is still open when its change merges. */
export const SELF_MERGE_QUESTION_MARKER = "question up";
export const MOCK_SELF_MERGE_QUESTION_TITLE = "Keep the old meter readings?";
/** Beside the marker: GitHub refuses this merge, which the journey's stand-in is told to. */
export const SELF_MERGE_REFUSED_MARKER = "refused";
export const MOCK_SELF_MERGE_FAILED_TITLE = "The meter fix did not merge";
/** Beside the marker: a standing direction leaves this merge to the person. */
export const SELF_MERGE_ASKS_FIRST_MARKER = "asking first";
export const MOCK_SELF_MERGE_CHANGE_TITLE = "fix: the meter reads on time on its own";

export const selfMergeNote: Scenario =
  () =>
  ({
    body,
    isFirstmate,
    wantsStream,
    latestUserTail,
    hasToolResults,
  }): ScenarioAnswer | undefined => {
    // The wake a merge that did not go in sends: this first mate tells the person on a card.
    if (
      isFirstmate &&
      wantsStream &&
      !hasToolResults &&
      latestUserTail.includes("Cannot merge") &&
      latestUserTail.includes(SELF_MERGE_REFUSED_MARKER)
    )
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              title: MOCK_SELF_MERGE_FAILED_TITLE,
              body: "<p>GitHub refused it. Its crewmate can bring it up to date.</p>",
              actions: [
                { id: "repair", label: "Bring it up to date", default: true },
                { id: "leave", label: "Leave it" },
              ],
            },
          },
        ],
      };
    if (isFirstmate || !wantsStream || !body.includes(SELF_MERGE_NOTE_PROMPT_MARKER))
      return undefined;
    const messages = (JSON.parse(body) as ChatRequest).messages ?? [];
    const results = messages.flatMap(toolResults);
    const gitReading = [
      ...results,
      ...messages
        .filter((message) => message.role === "user")
        .map((message) => messageText(message.content)),
    ].find((reading) => /https:\/\/github[^\s]*\n[0-9a-f]{40}\n[0-9a-f]{40}/.test(reading));
    if (!calledTool(body, "bash"))
      return {
        calls: [
          {
            name: "bash",
            args: {
              background: true,
              command: `git commit --allow-empty -m "${MOCK_SELF_MERGE_CHANGE_TITLE}" && git push origin HEAD && git config --get remote.origin.url && git rev-parse main HEAD`,
            },
          },
        ],
      };
    if (!gitReading) return { text: "Waiting for the committed change." };
    if (calledTool(body, "emit_card")) return { text: "done" };
    const reading = results.findLast((result) => result.includes("facts: "));

    if (results.some((result) => result.includes("facts: ")))
      return {
        calls: [
          ...(body.includes(SELF_MERGE_QUESTION_MARKER)
            ? [
                {
                  name: "emit_card",
                  args: {
                    title: MOCK_SELF_MERGE_QUESTION_TITLE,
                    body: "<p>The old readings are kept for now.</p>",
                    actions: [
                      { id: "keep", label: "Keep them", default: true },
                      { id: "drop", label: "Drop them" },
                    ],
                  },
                },
              ]
            : []),
          {
            name: "emit_card",
            args: {
              title: MOCK_SELF_MERGE_CHANGE_TITLE,
              presentation: preparedRevision(body),
              actions: [
                {
                  id: "merge",
                  default: true,
                  effect: {
                    kind: "merge",
                    after: "close",
                    ...(body.includes(SELF_MERGE_ASKS_FIRST_MARKER)
                      ? { asks_first: "A standing direction asks before this merge." }
                      : {}),
                  },
                },
              ],
            },
          },
          {
            name: "report",
            args: { text: "The meter fix is open and its checks passed." },
          },
        ],
      };
    if (calledTool(body, "open_change")) return { calls: [{ name: "check_change", args: {} }] };
    if (!calledTool(body, "prepare_change"))
      return { calls: [prepareMockStory(MOCK_SELF_MERGE_CHANGE_TITLE, gitReading)] };
    return {
      calls: [
        {
          name: "open_change",
          args: { title: MOCK_SELF_MERGE_CHANGE_TITLE, presentation: preparedRevision(body) },
        },
      ],
    };
  };
