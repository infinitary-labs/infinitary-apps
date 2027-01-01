import type { AccountView } from "@shared/accounts";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import {
  CLAUDE_ACCESS_ALLOWANCE_TEXT,
  CLAUDE_ACCESS_LABEL,
  CLAUDE_ACCESS_REFUSED_TEXT,
  CLAUDE_ACCESS_TRY_AGAIN_LABEL,
  CLAUDE_GATEWAY_LABEL,
} from "@shared/claudeAccess";
import { CLAUDE_CLIENT_MISSING_TEXT, claudeClientOutdatedText } from "@shared/claudeClient";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { QuotaCreditsView, QuotaProviderView } from "@shared/quota";
import { KEYCHAIN_VALUE_FAILURE_DETAIL } from "@shared/quota";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountSettingItems, keepGoingItem } from "./AccountRow";
import { ACCOUNT_DRAWS } from "./accountPresses";
import { accountsSummary, offersKeepGoing, resetTimeWords } from "./accountRows";
import { firstmateAccountChoices, rowView } from "./SubscriptionsTab";
import { SUBSCRIPTIONS_WORDS } from "./subscriptionsWords";

const account: AccountView = {
  id: "acct_cl1",
  providerId: "anthropic-claude",
  kind: "subscription_oauth",
  label: "Personal",
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
};

describe("Subscriptions rowView: Keychain VALUE refusal", () => {
  it("shows the sensor's reason as a retryable failure, never a meter and never sign-in", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_access_denied",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_access_denied,
      stale: false,
      windows: [],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("unavailable");
    expect(view.stateText).toBe(KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_access_denied);
    expect(view.retry).toBe(true);
    expect(view.signIn).toBe(false);
    expect(view.meters).toEqual([]);
  });

  it("a locked store tells the truth: locked, and Retry asks to unlock it", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_locked",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_locked,
      stale: false,
      windows: [],
    };
    const view = rowView(account, row, Date.now());
    expect(view.retry).toBe(true);
    expect(view.signIn).toBe(false);
    expect(view.stateText).toBe(
      "macOS has locked your saved passwords. Retry, then enter your password to unlock them.",
    );
    // No grant dialog appears for a locked store, and the machinery word
    // stays off Settings (phase5-quota.spec.ts).
    expect(view.stateText).not.toMatch(/Always Allow|keychain/i);
  });

  it("the grant refusal keeps its Always Allow instruction", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_access_denied",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_access_denied,
      stale: false,
      windows: [],
    };
    expect(rowView(account, row, Date.now()).stateText).toMatch(/Retry, then choose Always Allow/);
  });

  it("keeps last-known-good meters with a Retry when the refresh was a Keychain refusal", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_access_denied",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_access_denied,
      stale: true,
      measuredAt: Date.now() - 3_600_000,
      windows: [{ id: "session", label: "session", percentRemaining: 74, pace: "behind" }],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("stale");
    expect(view.retry).toBe(true);
    expect(view.meters[0]?.percent).toBe(74);
    expect(view.signIn).toBe(false);
    expect(view.stateText).toBe(KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_access_denied);
  });

  it("a terminal auth_required row keeps the Sign in CTA, even with last-known-good windows", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "auth_required",
      reason: "rejected_after_renewal",
      stale: true,
      measuredAt: Date.now() - 3_600_000,
      windows: [{ id: "session", label: "session", percentRemaining: 74, pace: "behind" }],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("auth");
    expect(view.signIn).toBe(true);
    expect(view.retry).toBe(false);
    expect(view.stateText).toBe("Sign in again to see your allowance.");
    expect(view.meters).toEqual([]);
  });

  it("local needsReauth proof is the same CTA, even before a quota row lands", () => {
    const view = rowView({ ...account, needsReauth: true }, undefined, Date.now());
    expect(view.kind).toBe("auth");
    expect(view.signIn).toBe(true);
    expect(view.retry).toBe(false);
    expect(view.stateText).toBe("Sign in again to see your allowance.");
    expect(view.dot).toBe("danger");
    expect(view.stateTone).toBe("danger");
  });

  it("a no-interactive-session failure is retryable and never a re-auth CTA", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_no_interactive_session",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_no_interactive_session,
      stale: false,
      windows: [],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("unavailable");
    expect(view.stateText).toBe(KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_no_interactive_session);
    expect(view.retry).toBe(true);
    expect(view.signIn).toBe(false);
  });

  it("a missing grant is retryable and says the words the macOS dialog uses", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_needs_grant",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_needs_grant,
      stale: false,
      windows: [],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("unavailable");
    expect(view.retry).toBe(true);
    expect(view.signIn).toBe(false);
    // "Always Allow" is the difference between asking once and asking every
    // launch, so the row has to name the button rather than just say Retry.
    expect(view.stateText).toContain("Always Allow");
  });

  it("an unreadable store is retryable and never a re-auth CTA", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "unavailable",
      reason: "keychain_unreadable",
      detail: KEYCHAIN_VALUE_FAILURE_DETAIL.keychain_unreadable,
      stale: false,
      windows: [],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("unavailable");
    expect(view.retry).toBe(true);
    expect(view.signIn).toBe(false);
  });
});

describe("Subscriptions rowView: the machine has no Claude Code (F14)", () => {
  it("shows the backend's sentence with a not-ready dot, and neither a meter nor a sign-in", () => {
    const missing: AccountView = { ...account, detail: CLAUDE_CLIENT_MISSING_TEXT };
    const view = rowView(missing, undefined, Date.now());
    expect(view.stateText).toBe(CLAUDE_CLIENT_MISSING_TEXT);
    expect(view.dot).toBe("warn");
    expect(view.dotLabel).toBe("not ready");
    expect(view.signIn).toBe(false);
    expect(view.retry).toBe(false);
    expect(view.meters).toEqual([]);
    expect(view.stateTone).toBeUndefined();
  });

  it("keeps the sentence over a quota reading, because the remedy is the client, not the meter", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: "acct_cl1",
      status: "ok",
      stale: false,
      windows: [],
    };
    const outdated = claudeClientOutdatedText("2.1.100", "2.1.234");
    const view = rowView({ ...account, detail: outdated }, row, Date.now());
    expect(view.stateText).toBe(outdated);
    expect(view.meters).toEqual([]);
  });

  it("gives a sign-out precedence: a disconnected row is first-run copy, not the client sentence", () => {
    const view = rowView(
      { ...account, connected: false, detail: CLAUDE_CLIENT_MISSING_TEXT },
      undefined,
      Date.now(),
    );
    expect(view.kind).toBe("disconnected");
    expect(view.stateText).toBe(SUBSCRIPTIONS_WORDS.claudeFirstRun);
  });
});

// The approved plan: each Claude row says which login it uses, so a person
// can tell an account signed in for Infinitary only from one still on the
// Terminal's login (docs/claude-client.md).
describe("Subscriptions rowView: which login a Claude row uses", () => {
  it("names an own folder's login and the Terminal's after the plan and email", () => {
    const own = { ...account, plan: "Max", identity: "alex@example.com" };
    expect(rowView({ ...own, claudeLogin: "own-folder" }, undefined, 0).sub).toBe(
      "Max\u2003alex@example.com\u2003signed in for Infinitary only",
    );
    expect(rowView({ ...own, claudeLogin: "terminal" }, undefined, 0).sub).toBe(
      "Max\u2003alex@example.com\u2003the Claude sign-in your terminal uses",
    );
  });

  // INF-16373's approved plan, part email-once: a row says an account's email
  // once. A Claude account is named by the email that signed in, so its second
  // line leaves the email out; a renamed account still shows it there.
  it("says the email once when the row's name is that email", () => {
    const claude: AccountView = {
      ...account,
      label: "alex@example.com",
      identity: "alex@example.com",
      plan: "Max",
      claudeLogin: "own-folder",
    };
    expect(rowView(claude, undefined, 0).sub).toBe("Max\u2003signed in for Infinitary only");
    expect(rowView({ ...claude, label: "Work" }, undefined, 0).sub).toBe(
      "Max\u2003alex@example.com\u2003signed in for Infinitary only",
    );
  });
});

describe("Subscriptions rowView: Claude first-run", () => {
  const unsigned: AccountView = { ...account, connected: false };

  it("treats a missing Claude login as first-run, not a failed re-auth", () => {
    const view = rowView(unsigned, undefined, Date.now());
    expect(view.kind).toBe("disconnected");
    expect(view.stateText).toBe(SUBSCRIPTIONS_WORDS.claudeFirstRun);
    expect(view.signIn).toBe(true);
    expect(view.stateTone).toBeUndefined();
    expect(view.dot).toBe("ring");
    expect(view.dotLabel).toBe("not signed in yet");
    expect(view.meters).toEqual([]);
  });

  it("keeps a disconnected non-Claude row as sign-in-again", () => {
    const other: AccountView = { ...unsigned, providerId: "openrouter" };
    const view = rowView(other, undefined, Date.now());
    expect(view.stateText).toBe("Sign in again.");
    expect(view.stateTone).toBe("danger");
    expect(view.signIn).toBe(true);
    expect(view.dot).toBe("danger");
  });
});

describe("Subscriptions rowView: pending first read vs no reader", () => {
  const NO_READER = "API key set, Infinitary doesn't read the allowance for this provider.";

  it("a sensed provider with no snapshot row yet is reading, never the no-reader sentence", () => {
    for (const providerId of ["openai-codex", "xai", "anthropic-claude"] as const) {
      const sensed: AccountView = {
        ...account,
        id: `acct_${providerId}`,
        providerId,
        kind: providerId === "xai" ? "api_key" : "subscription_oauth",
      };
      const view = rowView(sensed, undefined, Date.now());
      expect(view.kind).toBe("pending");
      expect(view.stateText).toBe("reading…");
      expect(view.dot).toBe("ring");
      expect(view.dotLabel).toMatch(/reading…$/);
      expect(view.stateText).not.toContain("doesn't read the allowance");
      expect(view.meters).toEqual([]);
      expect(view.signIn).toBe(false);
    }
  });

  it("OpenRouter with no row keeps the no-reader sentence", () => {
    const openrouter: AccountView = {
      ...account,
      id: "acct_or",
      providerId: "openrouter",
      kind: "api_key",
    };
    const view = rowView(openrouter, undefined, Date.now());
    expect(view.kind).toBe("no_row");
    expect(view.stateText).toBe(NO_READER);
    expect(view.dotLabel).toBe("API key set, no allowance reading");
  });

  it("a failed first read leaves pending and uses the sensor's own status", () => {
    const row: QuotaProviderView = {
      provider: "claude",
      label: "Claude",
      accountId: account.id,
      status: "unavailable",
      reason: "network",
      detail: "Your allowance couldn't be read just now.",
      stale: false,
      windows: [],
    };
    const view = rowView(account, row, Date.now());
    expect(view.kind).toBe("unavailable");
    expect(view.stateText).toBe("Your allowance couldn't be read just now.");
    expect(view.stateText).not.toBe("reading…");
  });
});

describe("Firstmate account choices", () => {
  const codex = (id: string, label: string, extra: Partial<AccountView> = {}): AccountView => ({
    ...account,
    id,
    providerId: "openai-codex",
    label,
    ...extra,
  });
  const noRow = () => undefined;

  it("lists only the accounts of the provider Firstmate answers with, in the list's order", () => {
    const accounts = [
      codex("acct_cx1", "Personal"),
      account,
      codex("acct_cx2", "Work", { pinned: true }),
    ];
    expect(firstmateAccountChoices(accounts, "openai-codex", noRow, Date.now())).toEqual([
      { id: "acct_cx1", label: "Personal" },
      { id: "acct_cx2", label: "Work" },
    ]);
  });

  it("offers no choice for a provider with one account, or before Firstmate has one", () => {
    const accounts = [codex("acct_cx1", "Personal"), account];
    expect(firstmateAccountChoices(accounts, "openai-codex", noRow, Date.now())).toEqual([]);
    expect(firstmateAccountChoices(accounts, "anthropic-claude", noRow, Date.now())).toEqual([]);
    expect(firstmateAccountChoices(accounts, undefined, noRow, Date.now())).toEqual([]);
  });

  it("offers no choice unless two accounts can answer, however many are listed", () => {
    const accounts = [
      codex("acct_cx1", "Personal"),
      codex("acct_cx2", "Old team", { enabled: false }),
      codex("acct_cx3", "Lapsed", { needsReauth: true }),
    ];
    expect(firstmateAccountChoices(accounts, "openai-codex", noRow, Date.now())).toEqual([]);
    // Old team resumed: two can answer, and the lapsed one stays listed.
    const resumed = accounts.map((entry) =>
      entry.id === "acct_cx2" ? { ...entry, enabled: true } : entry,
    );
    expect(
      firstmateAccountChoices(resumed, "openai-codex", noRow, Date.now()).map((choice) => [
        choice.id,
        choice.unavailable,
      ]),
    ).toEqual([
      ["acct_cx1", undefined],
      ["acct_cx2", undefined],
      ["acct_cx3", "sign in again"],
    ]);
  });

  it("keeps an account that cannot run Firstmate listed, with its row's word for why", () => {
    const accounts = [
      codex("acct_cx1", "Personal"),
      codex("acct_cx2", "Old team", { enabled: false }),
      codex("acct_cx3", "Lapsed", { needsReauth: true }),
      codex("acct_cx4", "Signed out", { connected: false }),
      codex("acct_cx5", "No client", { detail: "Something it needed is missing on this Mac." }),
      codex("acct_cx6", "Work"),
    ];
    const rejected: QuotaProviderView = {
      provider: "codex",
      label: "Codex",
      accountId: "acct_cx1",
      status: "auth_required",
      stale: false,
      windows: [],
    };
    const choices = firstmateAccountChoices(accounts, "openai-codex", noRow, Date.now());
    expect(choices.map((choice) => [choice.label, choice.unavailable])).toEqual([
      ["Personal", undefined],
      ["Old team", "paused"],
      ["Lapsed", "sign in again"],
      ["Signed out", "sign in again"],
      ["No client", "not ready"],
      ["Work", undefined],
    ]);
    // The vendor's own refusal of a sign-in counts the same as local proof,
    // which leaves one account that can answer: no choice.
    const read = firstmateAccountChoices(
      accounts,
      "openai-codex",
      (entry) => (entry.id === "acct_cx1" ? rejected : undefined),
      Date.now(),
    );
    expect(read).toEqual([]);
  });

  // INF-9071 part 1: one-active providers (Antigravity) list only the active account
  // in the First mate account picker, and offer Make active in non-active rows' menus.
  it("lists only the active account for a one-active provider and offers Make active on non-active rows", () => {
    const ag = (id: string, label: string, extra: Partial<AccountView> = {}): AccountView => ({
      ...account,
      id,
      providerId: ANTIGRAVITY_PROVIDER_ID,
      label,
      ...extra,
    });
    const active = ag("acct_ag1", "Personal", { pinned: true });
    const other = ag("acct_ag2", "Work", { pinned: false });
    const paused = ag("acct_ag3", "Spare", { pinned: false, enabled: false });
    // Even with multiple enabled Antigravity accounts, only the active one is eligible,
    // so the multi-account picker returns [].
    expect(
      firstmateAccountChoices([active, other], ANTIGRAVITY_PROVIDER_ID, noRow, Date.now()),
    ).toEqual([]);

    const noop = { onTogglePin: () => {}, onStartRename: () => {}, onSetEnabled: () => {} };
    expect(accountSettingItems(active, noop).prefer).toBeNull();
    const makeActive = accountSettingItems(other, noop).prefer;
    expect(makeActive).toMatchObject({ id: "make-active", label: "Make active" });
    expect(makeActive && "checked" in makeActive ? makeActive.checked : undefined).toBeUndefined();
    expect(accountSettingItems(paused, noop).prefer).toMatchObject({
      id: "make-active",
      disabled: true,
    });
  });
});

describe("Subscriptions rowView: scope forecasts", () => {
  const now = 1_800_000_000_000;
  const hour = 3600_000;
  const modelWindow = {
    id: "model:opus",
    label: "Opus",
    percentRemaining: 90,
    resetsAtMs: now + hour / 2,
    windowSeconds: 3600,
  };
  const resets = resetTimeWords(modelWindow.resetsAtMs, now);
  const view = (windows: QuotaProviderView["windows"], extra: Partial<QuotaProviderView> = {}) =>
    rowView(
      account,
      {
        provider: "claude",
        label: "Claude",
        status: "ok",
        stale: false,
        windows,
        ...extra,
      },
      now,
    );

  it("never warns of model-only exhaustion beyond or exactly at reset", () => {
    for (const percentRemaining of [90, 50, 100]) {
      expect(view([{ ...modelWindow, percentRemaining }]).verdict).toEqual({
        text: "on pace",
        tone: "ok",
      });
    }
  });

  it("still warns of exhaustion before reset and an already empty model scope", () => {
    expect(view([{ ...modelWindow, percentRemaining: 10 }]).verdict).toEqual({
      text: `empty in 3m\u2003${resets}`,
      tone: "danger",
    });
    expect(view([{ ...modelWindow, percentRemaining: 0 }]).verdict).toEqual({
      text: `empty now\u2003${resets}`,
      tone: "danger",
    });
  });

  it("never bypasses an unread or unmeasurable account-wide bound", () => {
    for (const missing of [
      { id: "session", label: "session" },
      { id: "session", label: "session", percentRemaining: 95 },
      {
        id: "session",
        label: "session",
        percentRemaining: 95,
        resetsAtMs: now - 1,
        windowSeconds: 3600,
      },
    ]) {
      for (const percentRemaining of [90, 10]) {
        const readable = { ...modelWindow, percentRemaining };
        expect(view([missing, readable]).verdict).toBeUndefined();
        // A nearly empty bound may name its own reset once every percent is read, but never a forecast.
        const nearlyEmpty = percentRemaining === 10 && missing.percentRemaining !== undefined;
        expect(view([missing, { ...readable, id: "weekly" }]).verdict).toEqual(
          nearlyEmpty ? { text: resets, tone: "danger" } : undefined,
        );
      }
    }
  });

  it("keeps the account-wide scope authoritative and excludes extra usage", () => {
    expect(
      view([
        { ...modelWindow, id: "session" },
        { ...modelWindow, percentRemaining: 10 },
      ]).verdict,
    ).toEqual({ text: "on pace ✓", tone: "ok" });
    expect(
      view([{ ...modelWindow, id: "extra_usage", percentRemaining: 0 }]).verdict,
    ).toBeUndefined();
  });

  it("selects the lowest model scope without ignoring its other bounds", () => {
    const lower = { ...modelWindow, id: "model:fable", percentRemaining: 10 };
    expect(view([modelWindow, lower]).verdict).toEqual({
      text: `empty in 3m\u2003${resets}`,
      tone: "danger",
    });
    expect(view([lower, modelWindow]).verdict).toEqual({
      text: `empty in 3m\u2003${resets}`,
      tone: "danger",
    });
    const unread = { id: "model:fable:1h", label: "Fable" };
    expect(view([modelWindow, lower, unread]).verdict).toBeUndefined();
    expect(view([unread, modelWindow, lower]).verdict).toBeUndefined();
  });

  it("allows an untriggered scope but derives nothing from a stale or expired reading", () => {
    expect(view([{ id: "model:opus", label: "Opus", percentRemaining: 100 }]).verdict).toEqual({
      text: "on pace",
      tone: "ok",
    });
    expect(view([{ ...modelWindow, resetsAtMs: now }]).verdict).toBeUndefined();
    expect(view([modelWindow], { stale: true, measuredAt: now - hour }).verdict).toEqual({
      text: "as of 1h ago",
      tone: "warn",
    });
  });
});

describe("Subscriptions rowView: when an empty or nearly empty row resets", () => {
  const hour = 3600_000;
  /** Monday, December 28, 2026, 10:00 AM in New York. */
  const now = Date.UTC(2026, 11, 28, 15);
  /** Thursday, December 31, 2026, 5:00 PM in New York. */
  const thursday = Date.UTC(2026, 11, 31, 22);
  const weekly = { id: "weekly", label: "weekly", resetsAtMs: thursday, windowSeconds: 604_800 };
  const row = (windows: QuotaProviderView["windows"], extra: Partial<QuotaProviderView> = {}) =>
    rowView(
      account,
      { provider: "claude", label: "Claude", status: "ok", stale: false, windows, ...extra },
      now,
    );
  /** Intl writes a narrow no-break space before AM and PM. */
  const plain = (text: string | undefined) => text?.replace(/[\u00a0\u202f]/g, " ");
  const verdict = (windows: QuotaProviderView["windows"]) => plain(row(windows).verdict?.text);

  afterEach(() => vi.unstubAllEnvs());

  it("ends an empty in or empty now verdict with the limiting window's reset", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(verdict([{ ...weekly, percentRemaining: 30 }])).toBe(
      "empty in 1d 14h\u2003resets Thu 5:00 PM EST",
    );
    expect(verdict([{ ...weekly, percentRemaining: 0 }])).toBe(
      "empty now\u2003resets Thu 5:00 PM EST",
    );
    // The session runs out first, so its reset is the one named.
    const session = {
      id: "session",
      label: "session",
      percentRemaining: 20,
      resetsAtMs: now + 2 * hour,
      windowSeconds: 18_000,
    };
    expect(verdict([{ ...weekly, percentRemaining: 30 }, session])).toBe(
      "empty in 45m\u2003resets Mon 12:00 PM EST",
    );
  });

  it("keeps a row with room short, and says the reset from the meter's danger boundary down", () => {
    vi.stubEnv("TZ", "America/New_York");
    // One hour of a week left, so any allowance above 1% lasts through the reset.
    const ending = { ...weekly, resetsAtMs: now + hour };
    expect(verdict([{ ...ending, percentRemaining: 100 }])).toBe("on pace ✓");
    expect(verdict([{ ...ending, percentRemaining: 10.5 }])).toBe("on pace ✓");
    expect(verdict([{ ...ending, percentRemaining: 10 }])).toBe(
      "on pace ✓\u2003resets Mon 11:00 AM EST",
    );
  });

  it("says the reset alone when a nearly empty window has no pace to forecast from", () => {
    vi.stubEnv("TZ", "America/New_York");
    const monthly = { id: "monthly", label: "monthly", resetsAtMs: thursday };
    const said = row([{ ...monthly, percentRemaining: 8 }]).verdict;
    expect({ ...said, text: plain(said?.text) }).toEqual({
      text: "resets Thu 5:00 PM EST",
      tone: "danger",
    });
    expect(verdict([{ ...monthly, percentRemaining: 11 }])).toBeUndefined();
    expect(verdict([{ ...monthly, percentRemaining: 8, resetsAtMs: undefined }])).toBeUndefined();
  });

  it("names the last reset when several windows are empty", () => {
    vi.stubEnv("TZ", "America/New_York");
    const session = {
      id: "session",
      label: "session",
      percentRemaining: 0,
      resetsAtMs: now + hour,
      windowSeconds: 18_000,
    };
    const spent = { ...weekly, percentRemaining: 0 };
    for (const windows of [
      [session, spent],
      [spent, session],
    ])
      expect(verdict(windows)).toBe("empty now\u2003resets Thu 5:00 PM EST");
    // A reset already past says nothing of the next one, so the session's alone would be too early.
    expect(verdict([session, { ...spent, resetsAtMs: now - hour }])).toBe("empty now");
    // The weekly reset is unknown, so the session's alone would say too early a time.
    expect(verdict([session, { id: "weekly", label: "weekly", percentRemaining: 0 }])).toBe(
      "empty now",
    );
    // An unread weekly allowance may be empty too, whether or not its reset is known.
    const unread = { id: "weekly", label: "weekly", windowSeconds: 604_800 };
    for (const bound of [unread, { ...unread, resetsAtMs: thursday }]) {
      expect(verdict([session, bound])).toBe("empty now");
      expect(verdict([bound, session])).toBe("empty now");
    }
  });

  it("says nothing of an unknown or past reset, or on a stale or paused row", () => {
    expect(verdict([{ id: "weekly", label: "weekly", percentRemaining: 0 }])).toBe("empty now");
    expect(verdict([{ ...weekly, percentRemaining: 0, resetsAtMs: now }])).toBe("empty now");
    const spent = [{ ...weekly, percentRemaining: 0 }];
    expect(row(spent, { stale: true, measuredAt: now - hour }).verdict?.text).toBe("as of 1h ago");
    expect(
      rowView(
        { ...account, enabled: false },
        { provider: "claude", label: "Claude", status: "ok", stale: false, windows: spent },
        now,
      ).verdict?.text,
    ).toBe("paused");
  });

  it("writes every reset in the time zone of the computer showing the row", () => {
    // A computer on UTC read this window and worded its reset there: already Friday.
    const read = {
      ...weekly,
      percentRemaining: 0,
      resetsAtMs: Date.UTC(2027, 0, 1, 1),
      resetText: "resets Fri",
    };
    const shown = () => {
      const view = row([read]);
      return [plain(view.verdict?.text), view.meters[0]?.resetText];
    };
    vi.stubEnv("TZ", "America/New_York");
    expect(shown()).toEqual(["empty now\u2003resets Thu 8:00 PM EST", "resets Thu"]);
    // The same row after its viewer travels.
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(shown()).toEqual(["empty now\u2003resets Thu 5:00 PM PST", "resets Thu"]);
    vi.stubEnv("TZ", "UTC");
    expect(shown()).toEqual(["empty now\u2003resets Fri 1:00 AM UTC", "resets Fri"]);
  });

  it("names the zone in force at the reset, and the date a week or more away", () => {
    const words = (at: number, from: number, zone: string) => {
      vi.stubEnv("TZ", zone);
      return plain(resetTimeWords(at, from));
    };
    // New York is on EST on March 13, 2027 and on EDT after March 14.
    const march = Date.UTC(2027, 2, 13, 15);
    expect(words(Date.UTC(2027, 2, 15, 21), march, "America/New_York")).toBe(
      "resets Mon 5:00 PM EDT",
    );
    expect(words(thursday, thursday - 6 * 24 * hour, "America/New_York")).toBe(
      "resets Thu 5:00 PM EST",
    );
    // Less than seven days of hours away, yet on this weekday next week.
    expect(words(thursday, thursday - 7 * 24 * hour + hour, "America/New_York")).toBe(
      "resets Thu, Dec 31 5:00 PM EST",
    );
    // The same across the spring clock change: 167.5 hours.
    expect(
      words(Date.UTC(2027, 2, 20, 21), Date.UTC(2027, 2, 13, 21, 30), "America/New_York"),
    ).toBe("resets Sat, Mar 20 5:00 PM EDT");
    // Eight dates ahead, yet 167.25 hours across that change.
    expect(words(Date.UTC(2027, 2, 21, 4), Date.UTC(2027, 2, 14, 4, 45), "America/New_York")).toBe(
      "resets Sun, Mar 21 12:00 AM EDT",
    );
    // A two-hour clock change: eight dates ahead, yet only 166.25 hours.
    expect(words(Date.UTC(2027, 3, 3, 22), Date.UTC(2027, 2, 27, 23, 45), "Antarctica/Troll")).toBe(
      "resets Sun, Apr 4 12:00 AM GMT+2",
    );
    // A week of hours away as the clocks go back, yet six dates ahead: next Saturday, so no date.
    expect(
      words(Date.UTC(2026, 10, 8, 4, 15), Date.UTC(2026, 10, 1, 4, 15), "America/New_York"),
    ).toBe("resets Sat 11:15 PM EST");
    // Later today stays short.
    expect(words(thursday, thursday - 2 * hour, "America/New_York")).toBe("resets Thu 5:00 PM EST");
    expect(words(thursday, thursday - 7 * 24 * hour, "America/New_York")).toBe(
      "resets Thu, Dec 31 5:00 PM EST",
    );
  });
});

describe("Subscriptions rowView: a withholding cut-off", () => {
  const ok: QuotaProviderView = {
    provider: "claude",
    label: "Claude",
    accountId: "acct_cl1",
    status: "ok",
    stale: false,
    windows: [
      {
        id: "session",
        label: "session",
        percentRemaining: 42,
        pace: "on_pace",
        resetsAtMs: Date.now() + 3_600_000,
      },
    ],
  };

  it("shows a sign-out hold, and Sign in, while the allowance still reads", () => {
    const view = rowView({ ...account, cutOff: { class: "signed_out", since: 1 } }, ok, Date.now());
    expect(view.meters).toHaveLength(1);
    expect(view.dotLabel).toBe(SUBSCRIPTIONS_WORDS.signedOutHoldLabel);
    expect(view.stateText).toBe(SUBSCRIPTIONS_WORDS.signedOutHoldText);
    expect(view.signIn).toBe(true);
  });

  // Outside issue #2408: the row asked for a sign-in that an address in the settings had refused.
  it("names an address that refused, with Try again and, until a reading is accepted, Sign in, whether or not the allowance reads", () => {
    const gateway = { source: "claude-settings" as const, said: "Only its own key." };
    const unread: QuotaProviderView = { ...ok, status: "error", windows: [] };
    for (const reading of [ok, unread]) {
      const row = (accepted?: true) =>
        rowView(
          {
            ...account,
            cutOff: {
              class: "signed_out",
              since: 1,
              gateway: { ...gateway, ...(accepted ? { accepted } : {}) },
            },
          },
          reading,
          Date.now(),
        );
      expect(row().dotLabel).toBe("address refused");
      expect(row()).toMatchObject({ tryAgain: true, signIn: true });
      expect(row().signInLabel).toBeUndefined();
      expect(row().stateText).toContain("press Sign in.");
      expect(row().stateText).toContain("Only its own key.");
      expect(row().stateText).toContain("Anthropic");
      expect(row(true).stateText).toContain("Only its own key.");
      expect(row(true)).toMatchObject({ tryAgain: true, signIn: false });
      expect(row(true).stateText).not.toContain("Anthropic");
      // A row with only Try again still counts as one waiting for a press.
      for (const waiting of [row(), row(true)])
        expect(accountsSummary([waiting])).toBe("1 account\u20031 needs a sign-in");
    }
  });

  // Outside issue #2408's Try again, shown at the press as every Settings change is (primitives/predicted-changes.md).
  it("shows the pressed account's row waiting for nothing at the press, and leaves another's refusal", () => {
    const cutOff = {
      class: "signed_out" as const,
      since: 1,
      gateway: { source: "claude-settings" as const, said: "Only its own key." },
    };
    const accounts = [
      { ...account, cutOff },
      { ...account, id: "acct_cl2", cutOff },
    ];
    const rows = ACCOUNT_DRAWS.tryAgain(account.id)(accounts).map((drawn) =>
      rowView(drawn, ok, Date.now()),
    );
    expect(rows.map((row) => [row.tryAgain, row.signIn])).toEqual([
      [undefined, false],
      [true, true],
    ]);
  });

  it("shows a refusal without offering Sign in", () => {
    const view = rowView({ ...account, cutOff: { class: "refused", since: 1 } }, ok, Date.now());
    expect(view.stateText).toBe(SUBSCRIPTIONS_WORDS.refusedHoldText);
    expect(view.signIn).toBe(false);
    expect(view.meters).toHaveLength(1);
  });

  // INF-8330: Claude's "Credit balance is too low" read as "This sign-in is
  // being refused." beside "Extra usage off", naming neither credits nor
  // extra usage.
  it("names a credits refusal as credits, not as a refused sign-in", () => {
    const view = rowView(
      { ...account, cutOff: { class: "refused", since: 1, credits: true } },
      ok,
      Date.now(),
    );
    expect(view.dotLabel).toBe("needs credits");
    expect(view.stateText).toBe("This sign-in's credit balance is too low.");
    expect(view.stateTone).toBe("danger");
    expect(view.signIn).toBe(false);
    expect(view.meters).toHaveLength(1);
  });
});

/**
 * A Claude row on access an organization or the person set up for Claude
 * Code (INF-3449, the accepted plan: "The row says the access is set up by
 * the organization, shows no plan, and shows the allowance as not measured,
 * never zero"; a refused token command, or an address's own key, is renewed
 * where Claude Code's is, never through a browser sign-in).
 */
describe("Subscriptions rowView: Claude access set up for Claude Code", () => {
  const organization: AccountView = { ...account, kind: "api_key", access: "organization" };
  const notMeasured: QuotaProviderView = {
    provider: "claude",
    label: "Claude",
    accountId: "acct_cl1",
    status: "not_measured",
    stale: false,
    windows: [],
    detail: CLAUDE_ACCESS_ALLOWANCE_TEXT.organization,
  };

  it("names the organization in place of a plan and says the allowance is not measured", () => {
    const view = rowView({ ...organization, plan: "max" }, notMeasured, Date.now());
    expect(view.sub).toBe(CLAUDE_ACCESS_LABEL.organization);
    expect(view.meters).toHaveLength(0);
    expect(view.stateText).toBe(CLAUDE_ACCESS_ALLOWANCE_TEXT.organization);
    expect(view.signIn).toBe(false);
  });

  it("asks to renew a refused token command and offers Try again, never Sign in", () => {
    const view = rowView(
      { ...organization, cutOff: { class: "signed_out", since: 1 } },
      notMeasured,
      Date.now(),
    );
    expect(view.stateText).toBe(CLAUDE_ACCESS_REFUSED_TEXT.organization);
    expect(view.signIn).toBe(true);
    expect(view.signInLabel).toBe(CLAUDE_ACCESS_TRY_AGAIN_LABEL);
  });

  it("drops the email a subscription reading left behind once the access serves", () => {
    // An account signed in with a subscription before the update keeps the
    // email its last readings named; on access, it is not who signs in.
    const view = rowView(
      { ...organization, identity: "kun@example.com" },
      { ...notMeasured, account: "kun@example.com" },
      Date.now(),
    );
    expect(view.sub).toBe(CLAUDE_ACCESS_LABEL.organization);
  });

  it("says a subscription's requests go to the address in Claude Code's settings", () => {
    const view = rowView(
      { ...account, identity: "kun@example.com", plan: "Max", gateway: "claude-settings" },
      undefined,
      Date.now(),
    );
    expect(view.sub).toBe(
      `Max\u2003kun@example.com\u2003${CLAUDE_GATEWAY_LABEL["claude-settings"]}`,
    );
  });

  it("names the person's own Claude Code settings when the access is theirs", () => {
    const view = rowView(
      { ...account, kind: "api_key", access: "claude-settings" },
      notMeasured,
      Date.now(),
    );
    expect(view.sub).toBe(CLAUDE_ACCESS_LABEL["claude-settings"]);
  });
});

/**
 * The reader-claude-access part of the approved hub allowance plan: the
 * not-measured line names the allowance reader, and a row it measures
 * shows its windows with their age and a Reader tag.
 */
describe("Subscriptions rowView: an allowance reader on Claude Code access", () => {
  const now = Date.parse("2026-12-04T09:00:00Z");
  const access: AccountView = { ...account, kind: "api_key", access: "claude-settings" };
  const withReader: AccountView = { ...access, allowanceReader: "hub-usage --json" };
  const notMeasured: QuotaProviderView = {
    provider: "claude",
    label: "Claude",
    accountId: "acct_cl1",
    status: "not_measured",
    stale: false,
    windows: [],
    reason: "claude_access",
    detail: CLAUDE_ACCESS_ALLOWANCE_TEXT["claude-settings"],
  };
  const read: QuotaProviderView = {
    provider: "claude",
    label: "Claude",
    accountId: "acct_cl1",
    status: "ok",
    stale: false,
    measuredAt: now - 3 * 60_000,
    windows: [{ id: "seven_day", label: "weekly", percentRemaining: 62 }],
  };

  it("names the reader on the not-measured line of access with none", () => {
    const view = rowView(access, notMeasured, now);
    expect(view.stateText).toBe(
      `${CLAUDE_ACCESS_ALLOWANCE_TEXT["claude-settings"]} ${m.settingsSubscriptionsReaderLine()}`,
    );
    expect(view.meters).toEqual([]);
    expect(view.reader).toBeUndefined();
  });

  it("shows the windows a reader read, how old they are, and a Reader tag", () => {
    const view = rowView(withReader, read, now);
    expect(view.kind).toBe("ok");
    expect(view.meters.map((meter) => [meter.label, meter.percent])).toEqual([["weekly", 62]]);
    // The age stays on one line: its spaces do not break.
    expect(view.sub).toBe(
      `${CLAUDE_ACCESS_LABEL["claude-settings"]}\u2003${m.settingsSubscriptionsAsOfMinutes({ minutes: "3" }).replaceAll(" ", "\u00a0")}`,
    );
    expect(view.reader).toBe(true);
  });

  it("keeps the last windows with their age and says why a later run read nothing", () => {
    const failed = {
      ...read,
      status: "unavailable" as const,
      stale: true,
      reason: "reader_timeout",
      detail: m.settingsSubscriptionsReaderTimeout(),
    };
    const view = rowView(withReader, failed, now);
    expect(view.kind).toBe("stale");
    expect(view.meters.map((meter) => meter.percent)).toEqual([62]);
    expect(view.verdict?.text).toBe(m.settingsSubscriptionsAsOfMinutes({ minutes: "3" }));
    expect(view.stateText).toBe(m.settingsSubscriptionsReaderTimeout());
  });
});

describe("Subscriptions rowView: credits past the allowance (INF-4104 piece 1)", () => {
  const now = 1_800_000_000_000;
  const reading = (
    provider: string,
    credits: QuotaProviderView["credits"],
    extra: Partial<QuotaProviderView> = {},
  ): QuotaProviderView => ({
    provider,
    label: provider,
    status: "ok",
    stale: false,
    windows: [{ id: "five_hour", label: "session", percentRemaining: 0 }],
    ...(credits ? { credits } : {}),
    ...extra,
  });
  const where = (site: string) => m.settingsSubscriptionsCreditsWhere({ site });

  it("says what the provider says, then where to change it", () => {
    expect(
      rowView(account, reading("claude", { state: "available", usedPercent: 12, inUse: true }), now)
        .credits,
    ).toBe(
      `${m.settingsSubscriptionsCreditsClaudeInUseUsed({ percent: formatNumber(12) })}\u2003${where("claude.ai")}`,
    );
    expect(rowView(account, reading("claude", { state: "off" }), now).credits).toBe(
      `${m.settingsSubscriptionsCreditsClaudeOff()}\u2003${where("claude.ai")}`,
    );
    const codex = { ...account, providerId: "openai-codex" };
    expect(
      rowView(codex, reading("codex", { state: "available", balance: "32684.7473575000" }), now)
        .credits,
    ).toBe(
      `${m.settingsSubscriptionsCreditsCodexBalance({
        balance: formatNumber(32684.7473575, { maximumFractionDigits: 2 }),
      })}\u2003${where("chatgpt.com")}`,
    );
  });

  // INF-4104 piece 2: the account's Keep going on credits switch.
  it("says the account keeps going on credits while its switch is on, in place of where to change it", () => {
    const keepsGoing = { ...account, keepGoingOnCredits: true };
    expect(
      rowView(keepsGoing, reading("claude", { state: "available", usedPercent: 12 }), now).credits,
    ).toBe(
      `${m.settingsSubscriptionsCreditsClaudeAvailableUsed({ percent: formatNumber(12) })}\u2003${m.settingsSubscriptionsCreditsKeepsGoing()}`,
    );
  });

  it("offers Keep going on credits on Claude and Codex rows, dim with the reason while credits are off", () => {
    const codex = { ...account, providerId: "openai-codex" };
    expect(offersKeepGoing(account)).toBe(true);
    expect(offersKeepGoing(codex)).toBe(true);
    expect(offersKeepGoing({ ...account, providerId: "github-copilot" })).toBe(false);
    expect(
      keepGoingItem(account, reading("claude", { state: "available" }), () => {}),
    ).toMatchObject({
      label: m.settingsSubscriptionsMenuKeepGoing(),
      detail: m.settingsSubscriptionsMenuKeepGoingDetail(),
    });
    const off = keepGoingItem(codex, reading("codex", { state: "off" }), () => {});
    expect(off).toMatchObject({
      disabled: true,
      detail: m.settingsSubscriptionsMenuKeepGoingOffCodex({ site: "chatgpt.com" }),
    });
    expect(
      keepGoingItem(
        { ...account, keepGoingOnCredits: true },
        reading("claude", { state: "off" }),
        () => {},
      ),
    ).toMatchObject({ label: m.settingsSubscriptionsMenuKeepGoing(), checked: true });
  });

  // The approved plan for OpenCode Go's credits: only its answers say what
  // the balance does, so the row says what is not known and what a refusal
  // said, and the item is never dim for a refusal.
  describe("an OpenCode Go account", () => {
    const go = { ...account, providerId: "opencode-go" };
    const on = { ...go, keepGoingOnCredits: true };
    const line = (view: typeof go, credits: QuotaCreditsView | undefined) =>
      rowView(view, reading("opencode-go", credits), now).credits;

    it("says nothing with the switch off and nothing known, and that it is not known with it on", () => {
      expect(line(go, undefined)).toBeUndefined();
      expect(line(on, undefined)).toBe("Use balance not known yet\u2003keeps going on credits");
      expect(line(on, { state: "available", inUse: true })).toBe(
        "Answering on your OpenCode balance now\u2003keeps going on credits",
      );
    });

    it("says what a refusal said and where to change it, and to press Refresh while the switch is on", () => {
      expect(line(go, { state: "off" })).toBe("Use balance off\u2003change it on opencode.ai");
      expect(line(go, { state: "spent" })).toBe(
        "OpenCode balance or budget used up\u2003change it on opencode.ai",
      );
      expect(line(on, { state: "off" })).toBe(
        "Use balance off\u2003change it on opencode.ai, then press Refresh",
      );
      expect(line(on, { state: "spent" })).toBe(
        "OpenCode balance or budget used up\u2003change it on opencode.ai, then press Refresh",
      );
    });

    it("offers the switch, never dim after a refusal", () => {
      expect(offersKeepGoing(go)).toBe(true);
      for (const state of ["off", "spent"] as const) {
        const item = keepGoingItem(go, reading("opencode-go", { state }), () => {});
        expect(item, state).not.toHaveProperty("disabled", true);
      }
    });
  });

  it("says nothing when the fact is unknown or the row is not a reading", () => {
    expect(rowView(account, reading("claude", undefined), now).credits).toBeUndefined();
    expect(rowView(account, reading("claude", { state: "unknown" }), now).credits).toBeUndefined();
    const unread = reading(
      "claude",
      { state: "available" },
      { status: "unavailable", windows: [], reason: "http_500" },
    );
    expect(rowView(account, unread, now).credits).toBeUndefined();
  });
});

// INF-5369 piece 6 (docs/quota.md, "Saved resets"): the count and where one is used.
describe("Subscriptions rowView: saved resets", () => {
  const now = 1_800_000_000_000;
  const codex = { ...account, providerId: "openai-codex" };
  const reading = (
    provider: string,
    savedResets: QuotaProviderView["savedResets"],
  ): QuotaProviderView => ({
    provider,
    label: provider,
    status: "ok",
    stale: false,
    windows: [{ id: "weekly", label: "weekly", percentRemaining: 16 }],
    ...(savedResets ? { savedResets } : {}),
  });

  it("says how many the account holds and where one is used, whether or not one applies now", () => {
    expect(rowView(codex, reading("codex", { available: 1, applicable: 0 }), now).savedResets).toBe(
      m.settingsSubscriptionsSavedResets({ count: 1, site: "chatgpt.com" }),
    );
    expect(rowView(codex, reading("codex", { available: 3 }), now).savedResets).toBe(
      m.settingsSubscriptionsSavedResets({ count: 3, site: "chatgpt.com" }),
    );
  });

  it("says nothing when none are held, the count is unknown, or the provider has no saved resets", () => {
    expect(rowView(codex, reading("codex", { available: 0 }), now).savedResets).toBeUndefined();
    expect(rowView(codex, reading("codex", undefined), now).savedResets).toBeUndefined();
    expect(rowView(account, reading("claude", { available: 1 }), now).savedResets).toBeUndefined();
  });
});

// INF-8749: a Claude row on the Terminal's login keeps its own Sign in by the
// same condition that raises the once-more card, so it is still there once the
// card is gone.
describe("a Claude row still on the Terminal's login", () => {
  const terminal: AccountView = {
    ...account,
    identity: "alex@example.com",
    claudeLogin: "terminal",
  };
  it("offers its own Sign in beside its allowance, and its line names the Terminal's login", () => {
    const view = rowView(
      terminal,
      {
        provider: "claude",
        label: "Claude",
        accountId: terminal.id,
        status: "ok",
        stale: false,
        windows: [{ id: "session", label: "5h", percentRemaining: 80 }],
      },
      Date.now(),
    );
    expect(view.signIn).toBe(true);
    expect(view.meters).toHaveLength(1);
    expect(view.sub).toContain("the Claude sign-in your terminal uses");
  });

  it("offers none once it has a folder of its own, while paused, or for access a company set up", () => {
    const now = Date.now();
    expect(rowView({ ...terminal, claudeLogin: "own-folder" }, undefined, now).signIn).toBeFalsy();
    expect(rowView({ ...terminal, enabled: false }, undefined, now).signIn).toBeFalsy();
    expect(rowView({ ...terminal, access: "organization" }, undefined, now).signIn).toBeFalsy();
  });
});
