import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseUsageReport } from "./usageReport";

/**
 * Intent: INF-3776's approved plan - the Antigravity allowance shows the
 * Gemini group's limits from the program's own usage report, and a report
 * it cannot read shows no reading rather than a wrong one. The fixture is
 * the program's real answer to `agy -p /usage --output-format json`, with
 * its conversation id replaced.
 */

const REPORT = readFileSync("tests/fixtures/antigravity/usage-report.json", "utf8");
const NOW = Date.parse("2026-11-12T05:40:00Z");

describe("the Antigravity usage report", () => {
  it("reads the Gemini group's weekly limit as the plan's weekly window, leaving the other group out", () => {
    const windows = parseUsageReport(REPORT, NOW);

    expect(windows).toHaveLength(1);
    const [weekly] = windows ?? [];
    expect(weekly?.windowId).toBe("seven_day");
    expect(weekly?.status).toBe("allowed");
    expect(weekly?.utilization).toBeCloseTo(1 - 0.9783080220222473);
    expect(weekly?.resetsAt).toBe(Date.parse("2026-11-19T02:32:13Z"));
    expect(weekly?.at).toBe(NOW);
  });

  it("reads the Gemini group's five-hour limit as the plan's five_hour window", () => {
    // Intent: the captain's issue - the program's "5h" bucket was dropped. Real answer, trimmed.
    const report = JSON.parse(REPORT);
    report.command.data.groups[0].buckets.push({
      id: "gemini-5h",
      name: "Five Hour Limit Remaining",
      window: "5h",
      remaining_fraction: 0,
      reset_time: "2026-12-13T22:41:54Z",
    });
    const windows = parseUsageReport(JSON.stringify(report), NOW);

    expect(windows?.map((w) => w.windowId)).toEqual(["seven_day", "five_hour"]);
    expect(windows?.[1]).toMatchObject({
      status: "rejected",
      utilization: 1,
      resetsAt: Date.parse("2026-12-13T22:41:54Z"),
    });
  });

  it("reads a spent Gemini limit as refused", () => {
    const spent = REPORT.replace("0.9783080220222473", "0");

    expect(parseUsageReport(spent, NOW)?.[0]).toMatchObject({ status: "rejected", utilization: 1 });
  });

  it("reads nothing from an answer that is not the usage report", () => {
    expect(parseUsageReport("", NOW)).toBeUndefined();
    expect(parseUsageReport("Please sign in", NOW)).toBeUndefined();
    const withoutGemini = JSON.parse(REPORT);
    withoutGemini.command.data.groups = withoutGemini.command.data.groups.slice(1);
    expect(parseUsageReport(JSON.stringify(withoutGemini), NOW)).toBeUndefined();
  });

  it("reads nothing, rather than throwing, when the groups or their limits are not lists", () => {
    // A malformed report keeps the last reading: it must never break the read.
    const groupsNotList = JSON.parse(REPORT);
    groupsNotList.command.data.groups = { gemini: true };
    expect(parseUsageReport(JSON.stringify(groupsNotList), NOW)).toBeUndefined();
    const bucketsNotList = JSON.parse(REPORT);
    for (const group of bucketsNotList.command.data.groups) group.buckets = { weekly: 0.5 };
    expect(parseUsageReport(JSON.stringify(bucketsNotList), NOW)).toBeUndefined();
  });

  it("leaves out a window whose name it does not know, even one an object carries itself", () => {
    // A window id goes to the quota store as text; only "weekly" and "5h" are known.
    const unknown = JSON.parse(REPORT);
    for (const group of unknown.command.data.groups) {
      group.buckets = ["constructor", "toString", "five_hour"].map((window) => ({
        ...group.buckets[0],
        window,
      }));
    }
    expect(parseUsageReport(JSON.stringify(unknown), NOW)).toBeUndefined();
  });
});
