import { describe, expect, it, vi } from "vitest";
import type { InboxRow } from "../storage/inboxStore";
import { fitWaitWords } from "./findingWaits";
import { briefRuleLines, renderReviewBrief, reviewBriefParts } from "./reviewBrief";

// A review's brief on its lane, as a turn cut short gives it back to be
// delivered again (docs/delivery-rigor.md, "A finding that waits on other work").
const intent = { goal: "ignored", userWords: "Review it." };
const facts = (noWaitsOn: boolean) => ({
  builderTitle: "Fix the flaky meter test",
  branch: "fm/task-abc12345",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  changedFiles: ["src/meter.ts"],
  builderReport: "The meter test passes ten runs in a row.",
  ...(noWaitsOn ? { noWaitsOn: true as const } : {}),
});
const brief = (noWaitsOn: boolean) =>
  ({ id: 7, text: renderReviewBrief(intent, "direct-pr", facts(noWaitsOn)) }) as InboxRow;
// The rule lines the review keeps with its brief.
const ruleLines = briefRuleLines(reviewBriefParts(intent, "direct-pr", facts(false)).parts);

describe("a review's brief delivered again", () => {
  it("is worded for the computer that takes it, and left as it is when it fits", () => {
    const inbox = { revise: vi.fn(() => true) };
    // Only the row the brief's receipt names is its brief.
    expect(fitWaitWords(inbox, [brief(false)], false, { row: 8, ruleLines })[0]).toEqual(
      brief(false),
    );
    const [older] = fitWaitWords(inbox, [brief(false)], false, { row: 7, ruleLines });
    expect(older?.text).toContain("do not record that finding: hand it to the first mate");
    expect(older?.text).not.toContain("waitsOn");
    expect(inbox.revise).toHaveBeenCalledWith(7, older?.text);

    const [kept] = fitWaitWords(inbox, [brief(true)], true, { row: 7, ruleLines });
    expect(kept?.text).toContain("keep that finding with the task's key in waitsOn");
    expect(fitWaitWords(inbox, [brief(false)], true, { row: 7, ruleLines })[0]).toEqual(
      brief(false),
    );
    expect(inbox.revise).toHaveBeenCalledTimes(2);
  });
});
