import { describe, expect, it } from "vitest";
import { ROUND_FAST_MS, ROUND_SLOW_MS, WATCH_SLOW_MS, WatchGate } from "./watchGate";

/**
 * Outside request #422 (INF-16089): with under a fifth of its hourly calls
 * left, a sign-in's watches look every 15 minutes. Bitbucket Cloud names no
 * count left; it says NearLimit under 20% (`HostReading.low`).
 */
describe("a sign-in its host says is near its limit", () => {
  it("looks once in 15 minutes per watch", () => {
    const gate = new WatchGate();
    const start = Date.parse("2026-12-20T10:00:00Z");
    gate.started("bitbucket", "rule-1", start);
    gate.ended("bitbucket");
    gate.answered("bitbucket", { low: true }, start);
    expect(gate.held("bitbucket", "rule-1", start + WATCH_SLOW_MS - 1)).toBe("slowed");
    expect(gate.held("bitbucket", "rule-1", start + WATCH_SLOW_MS)).toBeUndefined();
    // A sign-in that said nothing of its limit is not slowed.
    gate.started("github", "rule-2", start);
    gate.ended("github");
    gate.answered("github", {}, start);
    expect(gate.held("github", "rule-2", start + 60_000)).toBeUndefined();
  });
});

/**
 * Dec 29, 2026: a round of watch reads can cost more than GitLab's whole
 * minute of 100 calls. Waiting for a window it fits would stop the watches for
 * good, so such a round goes at the slow pace (docs/forge.md, "The pace of the
 * watches").
 */
it("lets a round dearer than the whole limit go at the slow pace, not never", () => {
  const start = Date.parse("2026-12-29T10:00:00Z");
  let now = start;
  const gate = new WatchGate({
    roundStarted: () => {},
    roundLimits: () => [
      { limit: 100, most: 100, used: 0, cost: 150, othersRate: 0, resetAt: now + 60_000 },
    ],
  });
  expect(gate.joinsRound("gitlab.com", now)).toBe(true);
  now = start + ROUND_FAST_MS;
  expect(gate.joinsRound("gitlab.com", now)).toBe(false);
  now = start + ROUND_SLOW_MS;
  expect(gate.joinsRound("gitlab.com", now)).toBe(true);
});
