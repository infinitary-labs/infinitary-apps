import type { AccountView } from "@shared/accounts";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { hereAs } from "@shared/deviceNames";
import { inLanguage } from "@shared/i18n/current";
import type { QuotaProviderView } from "@shared/quota";
import { describe, expect, test } from "vitest";
import { rowView } from "./accountRows";

/**
 * Intent: issue 855 - an Antigravity row says why its newest allowance read
 * failed, instead of looking like a row that reads fine.
 */

/** Two days before the recorded report's weekly reset. */
const NOW_MS = 1_794_882_733_000;

const account: AccountView = {
  id: "acct_agy",
  providerId: ANTIGRAVITY_PROVIDER_ID,
  kind: "subscription_oauth",
  label: "Personal",
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
};

/**
 * The row `pushedProviderViews` builds at NOW_MS from the program's recorded
 * usage report (tests/fixtures/antigravity/usage-report.json).
 */
const read: QuotaProviderView = {
  provider: "antigravity",
  label: "Antigravity",
  accountId: "acct_agy",
  accountLabel: "Personal",
  status: "ok",
  stale: false,
  windows: [
    {
      id: "seven_day",
      label: "weekly",
      percentRemaining: 97.83080220222473,
      pace: "behind",
      resetText: "resets Thu",
      resetsAtMs: 1_795_055_533_000,
      windowSeconds: 604_800,
    },
  ],
};

const FAILED = "Your allowance couldn't be read last time.";

const SIGNED_OUT =
  "Your allowance couldn't be read last time: Antigravity CLI (agy) isn't signed in. Sign in to it in a terminal on this computer.";

const MISSING =
  "Your allowance couldn't be read last time: Antigravity CLI (agy) isn't installed on this computer.";

describe("a row whose newest Antigravity allowance read failed", () => {
  test("says the program is signed out, under the meter of the reading that still stands", () => {
    const view = rowView(account, { ...read, reason: "agy_signed_out" }, NOW_MS);

    expect(view.stateText).toBe(SIGNED_OUT);
    expect(view.meters.map((meter) => meter.percent)).toEqual([97.83080220222473]);
  });

  test("says a read failed beside a reading that has gone stale", () => {
    const view = rowView(account, { ...read, stale: true, reason: "agy_failed" }, NOW_MS);

    expect(view.stateText).toBe(FAILED);
    expect(view.meters.map((meter) => meter.percent)).toEqual([97.83080220222473]);
  });

  test("says the program is missing when nothing was ever read", () => {
    const view = rowView(account, { ...read, windows: [], reason: "agy_missing" }, NOW_MS);

    expect(view.stateText).toBe(MISSING);
    expect(view.meters).toEqual([]);
  });

  test("names the computer the account is on when the row is drawn for another computer", () => {
    const view = rowView(account, { ...read, reason: "agy_signed_out" }, NOW_MS);

    expect(hereAs(view.stateText ?? "", "Studio")).toBe(
      "Your allowance couldn't be read last time: Antigravity CLI (agy) isn't signed in. Sign in to it in a terminal on Studio.",
    );
  });

  // Intent: the review of upstream PR #1906 - a Czech window says this computer
  // in Czech on its own row, and still names the computer on another window.
  test("names this computer in the window's language, and the computer by name on another window", () => {
    const signedOut = inLanguage("cs", () =>
      rowView(account, { ...read, reason: "agy_signed_out" }, NOW_MS),
    ).stateText;
    const missing = inLanguage("cs", () =>
      rowView(account, { ...read, windows: [], reason: "agy_missing" }, NOW_MS),
    ).stateText;

    expect(signedOut).toBe(
      "Váš limit se minule nepodařilo načíst: Antigravity CLI (agy) není přihlášený. Přihlaste se k němu v terminálu, který spouští tento počítač.",
    );
    expect(missing).toBe(
      "Váš limit se minule nepodařilo načíst: tento počítač nemá nainstalovaný Antigravity CLI (agy).",
    );
    expect(hereAs(missing ?? "", "Studio")).toBe(
      "Váš limit se minule nepodařilo načíst: počítač Studio nemá nainstalovaný Antigravity CLI (agy).",
    );
  });

  test("says nothing of a failure when the newest read worked", () => {
    expect(rowView(account, read, NOW_MS).stateText).toBeUndefined();
  });
});
