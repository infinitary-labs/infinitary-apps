import { type AccountView, accountViewSchema } from "@shared/accounts";
import type { PanelComputerQuotas } from "@shared/personal/contracts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import {
  computerQuotasSchema,
  type QuotaProviderView,
  type QuotaSnapshotView,
} from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import {
  ComputerQuotas,
  computerQuotas,
  type QuotaComputer,
  startComputerQuotas,
} from "./computerQuotas";
import {
  type ClaudeNames,
  claudeAccountNames,
  panelSignInNames,
  stampPanelAccountLabels,
} from "./panelAccountLabels";
import { parseClaudeUsage } from "./providers/claude";

/**
 * The ask (issue #461): a panel reads the subscription limits of the main
 * computer and every paired one, a computer with none says why instead of
 * zero, and no email, organization, account id or credits reaches the panel.
 */

const READ_AT = 1_797_840_000_000;
const RESETS_AT = READ_AT + 2 * 3_600_000;

/** A Claude account as a vault keeps it: labelled with the email its client reports. */
const claudeAccount = (
  id: string,
  label: string,
  organization: string | undefined = "Builder's Studio",
): AccountView =>
  accountViewSchema.parse({
    id,
    providerId: CLAUDE_PROVIDER_ID,
    kind: "subscription_oauth",
    label,
    ...(label.includes("@") ? { identity: label } : {}),
    ...(organization ? { organization } : {}),
    enabled: true,
    connected: true,
    pinned: false,
    createdAt: READ_AT,
  });

/**
 * A Claude row as a vault's computer reads it. No computer sends a
 * `panelAccountLabel`: the home alone lays it on. It is here so a computer
 * that ever sent one could not name an account for a panel.
 */
const claudeRow = (accountId: string, email: string, left: number): QuotaProviderView => ({
  provider: "claude",
  label: "Claude",
  accountId,
  accountLabel: email,
  panelAccountLabel: "Account 1",
  account: email,
  plan: "max",
  status: "ok",
  stale: false,
  measuredAt: READ_AT,
  windows: [
    {
      id: "session",
      label: "session",
      percentRemaining: left,
      pace: "behind",
      resetText: "resets 18:00",
      resetsAtMs: RESETS_AT,
      windowSeconds: 18_000,
    },
  ],
  credits: { state: "available", usedPercent: 10 },
  keepGoingOnCredits: true,
});

const reading = (...providers: QuotaProviderView[]): QuotaSnapshotView => ({
  generatedAt: "2026-12-21T00:00:00.000Z",
  fetchedAt: READ_AT,
  providers,
});

const HOME = [claudeAccount("acct-home-sam", "sam@example.com")];

const homeReading = stampPanelAccountLabels(
  reading(claudeRow("acct-home-sam", "sam@example.com", 40)),
  HOME.map((account) => account.id),
);

const namesFor = (there: readonly AccountView[]): ClaudeNames => ({
  signIns: panelSignInNames(HOME, there),
  here: HOME,
});

const computer = (
  computerId: string,
  accounts: AccountView[],
  quota: QuotaSnapshotView,
): QuotaComputer => ({
  computerId,
  label: computerId === "mini" ? "Mac mini" : "Studio",
  reach: "in-reach",
  signIns: { accounts, quota },
});

const compose = (...computers: QuotaComputer[]) =>
  computerQuotas(
    { label: "MacBook Pro", snapshot: homeReading },
    computers,
    namesFor(computers.flatMap((entry) => entry.signIns?.accounts ?? [])),
  );

/** Each computer's rows as a panel would list them: the account's name and what is left. */
const rowsOf = (quotas: PanelComputerQuotas) =>
  quotas.computers.map(({ label, reading: said }) => [
    label,
    said.status === "known"
      ? said.providers.map((row) => [row.accountLabel, row.windows[0]?.percentRemaining])
      : said.reason,
  ]);

describe("computerQuotas", () => {
  it("lists the home first, then each computer, with every window as that computer read it", () => {
    const quotas = compose(
      computer(
        "mini",
        [claudeAccount("acct-mini-work", "sam@work.example.org")],
        reading(claudeRow("acct-mini-work", "sam@work.example.org", 73)),
      ),
    );
    expect(quotas.computers.map(({ computerId, label }) => [computerId, label])).toEqual([
      [null, "MacBook Pro"],
      ["mini", "Mac mini"],
    ]);
    expect(quotas.computers[1]?.reading).toEqual({
      status: "known",
      fetchedAt: READ_AT,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountLabel: "Account 2",
          plan: "max",
          status: "ok",
          stale: false,
          measuredAt: READ_AT,
          windows: [
            {
              id: "session",
              label: "session",
              percentRemaining: 73,
              pace: "behind",
              resetText: "resets 18:00",
              resetsAtMs: RESETS_AT,
              windowSeconds: 18_000,
            },
          ],
        },
      ],
    });
    // The wire schema strips what it does not name, so a field missing there would vanish in a window.
    expect(computerQuotasSchema.parse(quotas)).toEqual(quotas);
  });

  it("gives one Claude account one name under every computer, and no two accounts the same name", () => {
    const quotas = compose(
      computer(
        "mini",
        [
          // Claude Code there has not said its email yet.
          claudeAccount("acct-mini-new", "Personal"),
          claudeAccount("acct-mini-work", "sam@work.example.org"),
          claudeAccount("acct-mini-sam", "Sam@example.com"),
        ],
        reading(
          claudeRow("acct-mini-new", "Personal", 80),
          claudeRow("acct-mini-work", "sam@work.example.org", 73),
          claudeRow("acct-mini-sam", "Sam@example.com", 40),
        ),
      ),
      computer(
        "studio",
        [claudeAccount("acct-studio-work", "sam@work.example.org")],
        reading(claudeRow("acct-studio-work", "sam@work.example.org", 73)),
      ),
    );
    expect(rowsOf(quotas)).toEqual([
      ["MacBook Pro", [["Account 1", 40]]],
      [
        "Mac mini",
        [
          ["Account 3", 80],
          ["Account 2", 73],
          ["Account 1", 40],
        ],
      ],
      ["Studio", [["Account 2", 73]]],
    ]);
  });

  // The same email, organization and ids in every place a reading has free text, on both sides.
  it("carries no email, organization or account id, wherever the reading holds one", () => {
    const window = (id: string, label: string) => ({ id, label, percentRemaining: 62 });
    const telling = (accountId: string): QuotaProviderView[] => [
      {
        ...claudeRow(accountId, "sam@work.example.org", 73),
        // What an allowance reader's command printed: its labels are any short text.
        windows: [
          window("session", "session"),
          window("reader_1", "sam@work.example.org weekly"),
          window("reader_2", "builder's studio pool"),
          window(`left-${accountId}`, `of ${accountId}`),
          { ...window("reader_4", "Team pool"), resetText: "ask billing@else.example.net" },
        ],
      },
      {
        provider: "codex",
        label: "Codex for Builder's Studio",
        accountId: `${accountId}-codex`,
        accountLabel: "someone@else.example.net",
        plan: "Builder's Studio seat",
        status: "not_measured",
        stale: false,
        detail: "No usage for sam@work.example.org",
        windows: [],
      },
      {
        provider: "openrouter",
        label: "OpenRouter",
        accountId: `${accountId}-router`,
        accountLabel: "Team key",
        account: "Northwind",
        status: "error",
        stale: false,
        detail: "The reader said Northwind has no plan",
        windows: [],
      },
    ];
    const accounts = [claudeAccount("acct-mini-work", "sam@work.example.org")];
    const quotas = computerQuotas(
      {
        label: "MacBook Pro",
        snapshot: stampPanelAccountLabels(reading(...telling("acct-home-sam")), ["acct-home-sam"]),
      },
      [computer("mini", accounts, reading(...telling("acct-mini-work")))],
      namesFor(accounts),
    );
    expect(JSON.stringify(quotas)).not.toMatch(
      /@|acct-|builder's studio|northwind|credits|keepGoing/i,
    );
    const rows = (accountLabel: string) => [
      {
        provider: "claude",
        label: "Claude",
        accountLabel,
        plan: "max",
        status: "ok",
        stale: false,
        measuredAt: READ_AT,
        windows: [
          window("session", "session"),
          window("reader_1", "reader_1"),
          window("reader_2", "reader_2"),
          window("window_4", "window_4"),
          window("reader_4", "Team pool"),
        ],
      },
      { provider: "codex", label: "codex", status: "not_measured", stale: false, windows: [] },
      {
        provider: "openrouter",
        label: "OpenRouter",
        accountLabel: "Team key",
        status: "error",
        stale: false,
        windows: [],
      },
    ];
    expect(quotas.computers.map((entry) => entry.reading)).toEqual([
      { status: "known", fetchedAt: READ_AT, providers: rows("Account 1") },
      { status: "known", fetchedAt: READ_AT, providers: rows("Account 2") },
    ]);
  });

  // The ask is the subscription's limits: what is paid past them is credits, as a window too.
  it("leaves out the windows paid past the plan, which Claude reports beside the included ones", () => {
    const { windows } = parseClaudeUsage(
      {
        five_hour: { utilization: 27, resets_at: new Date(RESETS_AT).toISOString() },
        seven_day: { utilization: 41, resets_at: new Date(RESETS_AT).toISOString() },
        extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, utilization: 25 },
      },
      READ_AT,
    );
    expect(windows.map((window) => window.id)).toContain("extra_usage");
    const paid = { ...claudeRow("acct-mini-work", "sam@work.example.org", 73), windows };
    const accounts = [claudeAccount("acct-mini-work", "sam@work.example.org")];
    const [there] = compose(computer("mini", accounts, reading(paid))).computers.slice(1);
    expect(
      there?.reading.status === "known" &&
        there.reading.providers[0]?.windows.map((window) => [window.id, window.percentRemaining]),
    ).toEqual([
      ["five_hour", 73],
      ["seven_day", 59],
    ]);
  });

  // The review of issue #461's change: one email can hold a work seat and a personal plan.
  it("keeps two seats that share an email apart, and names one seat alike on two computers", () => {
    const email = "sam@example.com";
    const seats = (id: string, ...organizations: (string | undefined)[]) =>
      organizations.map((organization, index) =>
        claudeAccount(`${id}-${index}`, email, organization ?? ""),
      );
    const named = (here: AccountView[], ...there: AccountView[][]) =>
      claudeAccountNames({ signIns: panelSignInNames(here, there.flat()), here }, there);
    // The home holds the work seat; both computers hold both, listed either way round.
    expect(
      named(seats("home", "Work"), seats("mini", "Own", "Work"), seats("studio", "Work", "Own")),
    ).toEqual([
      ["Account 2", "Account 1"],
      ["Account 1", "Account 2"],
    ]);
    // Neither seat is the home's: the name its feed lines use goes to one of them alone.
    expect(named([], seats("mini", "Work", "Own"), seats("studio", "Own"))).toEqual([
      ["Account 1", "Account 2"],
      ["Account 2"],
    ]);
    // An account that has not said its organization is the email's one seat, or its own among several.
    expect(named(seats("home", "Work"), seats("mini", undefined))).toEqual([["Account 1"]]);
    expect(named(seats("home", "Work", "Own"), seats("mini", undefined))).toEqual([["Account 3"]]);
    expect(named(seats("home", undefined), seats("mini", undefined, undefined))).toEqual([
      ["Account 2", "Account 3"],
    ]);
  });

  it("says why a computer has no reading, and never a number for it", () => {
    const heard = {
      accounts: [claudeAccount("acct-mini-work", "sam@work.example.org")],
      quota: reading(claudeRow("acct-mini-work", "sam@work.example.org", 73)),
    };
    const base = { computerId: "mini", label: "Mac mini" };
    const reasonOf = (entry: Omit<QuotaComputer, "computerId" | "label">) =>
      compose({ ...base, ...entry }).computers[1]?.reading;
    // What it last said may be hours old, so out of reach shows no old number.
    expect(reasonOf({ reach: "out-of-reach", signIns: heard })).toEqual({
      status: "unknown",
      reason: "out-of-reach",
    });
    expect(reasonOf({ reach: "connecting", signIns: heard })).toEqual({
      status: "unknown",
      reason: "connecting",
    });
    expect(reasonOf({ reach: "in-reach", signIns: null })).toEqual({
      status: "unknown",
      reason: "missing",
    });
    expect(reasonOf({ reach: "in-reach", signIns: null, unanswered: true })).toEqual({
      status: "unknown",
      reason: "unavailable",
    });
    expect(reasonOf({ reach: "in-reach", signIns: { ...heard, quota: null } })).toEqual({
      status: "unknown",
      reason: "missing",
    });
  });

  it("says the home has no reading before its first one", () => {
    expect(
      computerQuotas({ label: "MacBook Pro", snapshot: undefined }, [], namesFor([])).computers,
    ).toEqual([
      { computerId: null, label: "MacBook Pro", reading: { status: "unknown", reason: "missing" } },
    ]);
  });
});

describe("ComputerQuotas", () => {
  it("pushes a new reading by itself, and nothing when the value did not move", () => {
    let left = 73;
    const pushed: PanelComputerQuotas[] = [];
    const quotas = new ComputerQuotas({
      compose: () =>
        compose(
          computer(
            "mini",
            [claudeAccount("acct-mini-work", "sam@work.example.org")],
            reading(claudeRow("acct-mini-work", "sam@work.example.org", left)),
          ),
        ),
      ask: () => {},
      emit: (value) => pushed.push(value),
    });
    quotas.changed();
    quotas.changed();
    expect(pushed).toHaveLength(1);
    left = 61;
    quotas.changed();
    expect(pushed.map((value) => rowsOf(value)[1])).toEqual([
      ["Mac mini", [["Account 2", 73]]],
      ["Mac mini", [["Account 2", 61]]],
    ]);
  });

  it("asks the computers when read, and pushes a computer's new name", () => {
    let name = "Mac mini";
    let renamed = () => {};
    const emit = vi.fn();
    const ask = vi.fn(async () => []);
    const quotas = startComputerQuotas({
      ownName: () => "MacBook Pro",
      homeQuota: {
        quota: { latest: () => homeReading } as never,
        claudeNames: () => namesFor([]),
      },
      devices: {
        list: () => [{ id: "mini", name, ownName: "mini.local" }] as never,
        subscribe: ((listener: () => void) => {
          renamed = listener;
          return () => {};
        }) as never,
      },
      deviceSignIns: {
        view: () => [{ deviceId: "mini", reach: "in-reach", signIns: null }] as never,
        read: ask as never,
      },
      emit,
    });
    expect(rowsOf(quotas.read())).toEqual([
      ["MacBook Pro", [["Account 1", 40]]],
      ["Mac mini", "missing"],
    ]);
    expect(ask).toHaveBeenCalledTimes(1);
    name = "Workshop Mac";
    renamed();
    expect(emit).toHaveBeenCalledTimes(1);
    const [channel, value] = emit.mock.calls[0] ?? [];
    expect(channel).toBe("inf:quota:computers");
    expect(rowsOf(value)[1]).toEqual(["Workshop Mac", "missing"]);
  });
});
