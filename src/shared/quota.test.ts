import { describe, expect, it } from "vitest";
import { panelQuotaSnapshot } from "./panelQuota";
import { formatResetDate, type QuotaSnapshotView } from "./quota";

/**
 * #1518: a panel granted `quota.snapshot` is handed `PanelQuotaSnapshot` and
 * nothing more. The reading includes the account's id and provider identity,
 * and labels the Claude account with its sign-in email, as the vault does.
 */
const reading: QuotaSnapshotView = {
  generatedAt: "2026-11-26T00:00:00.000Z",
  fetchedAt: 1_795_000_000_000,
  providers: [
    {
      provider: "claude",
      label: "Claude",
      accountId: "acct-claude-7f3e",
      accountLabel: "someone@example.com",
      panelAccountLabel: "Account 1",
      account: "someone@example.com",
      plan: "Max",
      status: "ok",
      stale: false,
      measuredAt: 1_794_999_000_000,
      keepGoingOnCredits: true,
      credits: { state: "available", usedPercent: 12, inUse: false },
      windows: [
        {
          id: "session",
          label: "session",
          percentRemaining: 62,
          pace: "behind",
          resetText: "resets 6pm",
          resetsAtMs: 1_795_010_000_000,
          startsAtMs: 1_794_992_000_000,
          windowSeconds: 18_000,
        },
      ],
    },
    {
      provider: "codex",
      label: "Codex",
      accountId: "acct-codex-21aa",
      accountLabel: "Work",
      panelAccountLabel: "Work",
      account: "Example Org",
      status: "rate_limited",
      reason: "vendor_429",
      retryAfter: "120",
      stale: true,
      measuredAt: 1_794_990_000_000,
      credits: { state: "available", balance: "32684.7473575000", unlimited: true },
      savedResets: { available: 2, applicable: 1 },
      detail: "Couldn't read this allowance just now.",
      windows: [],
    },
  ],
};

describe("panelQuotaSnapshot", () => {
  it("keeps the fields the panel contract names and leaves the account's identity out", () => {
    expect(panelQuotaSnapshot(reading)).toStrictEqual({
      fetchedAt: 1_795_000_000_000,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountLabel: "Account 1",
          plan: "Max",
          status: "ok",
          stale: false,
          measuredAt: 1_794_999_000_000,
          credits: { state: "available", usedPercent: 12, inUse: false },
          windows: [
            {
              id: "session",
              label: "session",
              percentRemaining: 62,
              pace: "behind",
              resetText: "resets 6pm",
              resetsAtMs: 1_795_010_000_000,
              windowSeconds: 18_000,
            },
          ],
        },
        {
          provider: "codex",
          label: "Codex",
          accountLabel: "Work",
          status: "rate_limited",
          stale: true,
          measuredAt: 1_794_990_000_000,
          credits: { state: "available", balance: "32684.7473575000", unlimited: true },
          savedResets: { available: 2, applicable: 1 },
          detail: "Couldn't read this allowance just now.",
          windows: [],
        },
      ],
    });
  });

  it("keeps zero saved resets, unknown credits and paid requests being off distinct", () => {
    const row = { status: "ok" as const, stale: false, windows: [] };
    const credits = { state: "unknown" as const, accountId: "acct-codex-21aa" };
    const savedResets = { available: 0, accountId: "acct-codex-21aa" };
    const projected = panelQuotaSnapshot({
      ...reading,
      providers: [
        { ...row, provider: "codex", label: "Codex", credits, savedResets },
        { ...row, provider: "copilot", label: "Copilot", credits: { state: "off" } },
      ],
    });
    expect(projected?.providers[0]?.credits).toStrictEqual({ state: "unknown" });
    expect(projected?.providers[0]?.savedResets).toStrictEqual({ available: 0 });
    expect(projected?.providers[1]?.credits).toStrictEqual({ state: "off" });
  });

  it("leaves a field the reading does not set absent rather than undefined", () => {
    const projected = panelQuotaSnapshot({
      generatedAt: "2026-11-26T00:00:00.000Z",
      fetchedAt: 1,
      providers: [
        {
          provider: "grok",
          label: "Grok",
          status: "unavailable",
          stale: false,
          windows: [{ id: "premium", label: "premium" }],
        },
      ],
    });
    expect(projected?.providers[0]).toStrictEqual({
      provider: "grok",
      label: "Grok",
      status: "unavailable",
      stale: false,
      windows: [{ id: "premium", label: "premium" }],
    });
  });

  it("names no account on a row the home did not name, rather than its label", () => {
    const projected = panelQuotaSnapshot({
      generatedAt: "2026-11-26T00:00:00.000Z",
      fetchedAt: 1,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountId: "acct-claude-7f3e",
          accountLabel: "someone@example.com",
          status: "ok",
          stale: false,
          windows: [],
        },
      ],
    });
    expect(projected?.providers[0]).toStrictEqual({
      provider: "claude",
      label: "Claude",
      status: "ok",
      stale: false,
      windows: [],
    });
  });

  it("answers null before the first reading", () => {
    expect(panelQuotaSnapshot(null)).toBeNull();
  });
});

// The approved plan for OpenCode Go's credits: a card names the local day of
// a monthly reset, since a weekday alone reads as this week's.
describe("the reset a run-out card names", () => {
  const now = new Date(2026, 11, 24, 10, 0).getTime();

  it("is the time today, the weekday within the week and the date after that", () => {
    expect(formatResetDate(new Date(2026, 11, 24, 16, 0).getTime(), now)).toBe("resets 4pm");
    expect(formatResetDate(new Date(2026, 11, 26, 16, 0).getTime(), now)).toBe("resets Sat");
    expect(formatResetDate(new Date(2027, 0, 14, 16, 0).getTime(), now)).toBe("resets Jan 14");
  });
});
