import { WRITE_ANSWERED_LEAD } from "../../../src/core/orchestrator/deliveryWakes";
import { FEEDBACK_TASK_GOAL } from "../../../src/core/orchestrator/feedbackFromApp";
import { FEEDBACK_REQUEST_NOTE } from "../../../src/core/orchestrator/wakes";
import { FEEDBACK_COMMAND, FEEDBACK_WORD } from "../../../src/shared/feedback";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * A /feedback report from the message box to the captain's click
 * (docs/feedback.md). Hermetic replay of the host's part, not a claim that
 * a live model follows the Feedback runbook: the stand-in first mate starts
 * a crewmate for the feedback request it was served, and the stand-in
 * crewmate drafts the report with the feedback command and puts the kept
 * write on its card beside its own Not now. The crewmate of the task the app
 * starts itself while the first mate cannot answer (`FEEDBACK_TASK_GOAL`)
 * drafts the same way.
 */
export const FEEDBACK_PROBLEM = "the merge card kept showing checks that had already finished";
export const FEEDBACK_TYPED = `${FEEDBACK_WORD} ${FEEDBACK_PROBLEM}`;
export const FEEDBACK_TASK_TITLE = "Report the merge card's stale checks";
export const FEEDBACK_CARD_TITLE = "Publish this problem report?";
export const FEEDBACK_ISSUE_TITLE = "Merge card keeps showing checks that already finished";
/** The words the crewmate writes; the host adds the diagnostics and the mark beneath them. */
export const FEEDBACK_WORDS = [
  "## What happened",
  "",
  "The merge card kept showing its checks as running after every check had finished.",
  "",
  "## What I expected",
  "",
  "The card shows the checks as passed once they finish.",
].join("\n");
export const FEEDBACK_FINAL_PARAGRAPH =
  "The stale check count corrected itself only after I closed and reopened the card.";
export const LONG_FEEDBACK_WORDS = [
  FEEDBACK_WORDS,
  "I noticed the stale check count after comparing the pull request list at https://github.com/infinitary-labs/infinitary-apps/pulls",
  "## How to reproduce",
  [
    "1. Open a merge card while its checks are pending. Keep the card open without switching to another task.",
    "2. In the browser, confirm the typecheck and the test run have finished. Return to the app without closing the card.",
    "3. Compare each check in the card with the corresponding check on GitHub.",
  ].join("\n"),
  "## What I checked",
  "The run had completed and the other checks on the pull request were already green. The Activity feed showed that the run had finished. The merge card still showed the earlier count while I read the run summary in another window.",
  "I saw the same mismatch after switching between the checks section and the conversation. It did not happen on a card that opened after all checks had finished.",
  FEEDBACK_FINAL_PARAGRAPH,
].join("\n\n");
const GOAL = "Draft a problem report for Infinitary's maker and ask the captain before it goes.";
const BODY_FILE = "feedback-report.md";

const call = (scripted: ScriptedCall): ScenarioAnswer => ({ calls: [scripted] });

const reportScenario =
  (words: string): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail }) => {
    if (!wantsStream) return undefined;
    const { user, results } = sinceLastUser(body);
    if (isFirstmate) {
      if (!user.includes(FEEDBACK_REQUEST_NOTE) || !user.includes(FEEDBACK_PROBLEM))
        return undefined;
      if (results.length === 0)
        return call({
          name: "spawn_crewmate",
          args: {
            title: FEEDBACK_TASK_TITLE,
            goal: GOAL,
            user_words: FEEDBACK_TYPED,
            shape: { rigor_ask: "quick" },
          },
        });
      return { text: "A crewmate is drafting the report for your review." };
    }
    if (!body.includes(GOAL) && !body.includes(FEEDBACK_TASK_GOAL)) return undefined;
    if (latestUserTail.includes(WRITE_ANSWERED_LEAD)) {
      if (results.length === 0)
        return call({
          name: "report",
          args: {
            text: "The captain published the report.",
            summary: "The captain published the problem report.",
          },
        });
      return { text: "Published." };
    }
    if (results.length === 0)
      return call({
        name: "bash",
        args: {
          command: `cat > ${BODY_FILE} <<'REPORT'\n${words}\nREPORT\n${FEEDBACK_COMMAND} draft --kind bug --title "${FEEDBACK_ISSUE_TITLE}" --body-file ${BODY_FILE}`,
        },
      });
    const ask = results[0]?.match(/ask: (wa[0-9a-f]+)/)?.[1];
    if (results.length === 1 && ask)
      return call({
        name: "emit_card",
        args: {
          id: "feedback-review",
          title: FEEDBACK_CARD_TITLE,
          body: "<p>This is the report as it would appear on Infinitary's public project.</p>",
          actions: [
            { id: "publish", effect: { kind: "request_write", ask } },
            { id: "not-now", label: "Not now", declines: true },
          ],
        },
      });
    if (results.length <= 2)
      return call({
        name: "report",
        args: {
          text: results.join("\n"),
          summary: "The report waits on the captain's review.",
        },
      });
    return { text: "The report is waiting on the captain." };
  };

export const feedbackReport = reportScenario(FEEDBACK_WORDS);
export const longFeedbackReport = reportScenario(LONG_FEEDBACK_WORDS);
