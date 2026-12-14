import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setTimeFormat } from "./i18n/current";
import { panelQuotaSnapshot, type QuotaSnapshotView, shownResetText } from "./quota";

/**
 * A panel granted `quota.snapshot` is handed `PanelQuotaSnapshot` and
 * nothing more. The reading below sets every field the sensor writes,
 * the account's id and the identity the provider reported among them, and
 * labels the Claude account with its sign-in email, as the vault does.
 */
// Local moments, so the reset falls on the day of the reading in every time zone.
const FETCHED_AT = new Date(2026, 10, 26, 12, 0).getTime();
const RESETS_AT = new Date(2026, 10, 26, 18, 0).getTime();
const reading: QuotaSnapshotView = {
  generatedAt: "2026-11-26T00:00:00.000Z",
  fetchedAt: FETCHED_AT,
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
      credits: { state: "available", usedPercent: 12, balance: "15.00", inUse: false },
      windows: [
        {
          id: "session",
          label: "session",
          percentRemaining: 62,
          pace: "behind",
          resetText: "resets 6pm",
          resetsAtMs: RESETS_AT,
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
      savedResets: { available: 2, applicable: 1 },
      detail: "Couldn't read this allowance just now.",
      windows: [],
    },
  ],
};

describe("panelQuotaSnapshot", () => {
  beforeEach(() => setTimeFormat("12h"));
  afterEach(() => setTimeFormat(undefined));

  it("keeps the fields the panel contract names and leaves the account's identity out", () => {
    expect(panelQuotaSnapshot(reading)).toStrictEqual({
      fetchedAt: FETCHED_AT,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountLabel: "Account 1",
          plan: "Max",
          status: "ok",
          stale: false,
          measuredAt: 1_794_999_000_000,
          windows: [
            {
              id: "session",
              label: "session",
              percentRemaining: 62,
              pace: "behind",
              resetText: "resets 6pm",
              resetsAtMs: RESETS_AT,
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
          detail: "Couldn't read this allowance just now.",
          windows: [],
        },
      ],
    });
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

// The review of the 24-hour clock: a reading taken before a clock change
// still says its reset on the clock now chosen, since its moment is saved.
describe("the reset line a view shows", () => {
  afterEach(() => setTimeFormat(undefined));
  const resetsAtMs = new Date(2026, 10, 11, 18, 0).getTime();
  const now = new Date(2026, 10, 11, 9, 0).getTime();

  it("words the saved moment on the chosen clock, not the provider's text from before", () => {
    setTimeFormat("24h");
    expect(shownResetText({ resetText: "resets 6pm", resetsAtMs }, now)).toBe("resets 18:00");
    setTimeFormat("12h");
    expect(shownResetText({ resetText: "resets 18:00", resetsAtMs }, now)).toBe("resets 6pm");
  });

  it("keeps the provider's text where no moment is known", () => {
    expect(shownResetText({ resetText: "resets soon" }, now)).toBe("resets soon");
  });
});
