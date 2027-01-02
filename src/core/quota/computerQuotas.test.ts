import { type AccountView, accountViewSchema } from "@shared/accounts";
import type { PanelComputerQuotas } from "@shared/personal/contracts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import {
  computerQuotasSchema,
  type QuotaProviderView,
  type QuotaSnapshotView,
} from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ownAllowance } from "../accounts/ownAccounts";
import { appPathsFor } from "../paths";
import { AccountVault } from "../pi/accountVault";
import {
  ComputerQuotas,
  computerQuotas,
  type QuotaComputer,
  startComputerQuotas,
} from "./computerQuotas";
import { startHomeQuotaReadings } from "./homeQuotaReadings";
import { claudeAccountPlaces } from "./panelAccountLabels";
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

const homeReading = reading(claudeRow("acct-home-sam", "sam@example.com", 40));

const home = (
  accounts: AccountView[] = HOME,
  quota: QuotaSnapshotView | null = homeReading,
): QuotaComputer => ({
  computerId: null,
  label: "MacBook Pro",
  reach: "in-reach",
  signIns: { accounts, quota },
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

const compose = (...computers: QuotaComputer[]) => computerQuotas([home(), ...computers]);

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
          ["Account 2", 80],
          ["Account 3", 73],
          ["Account 1", 40],
        ],
      ],
      ["Studio", [["Account 3", 73]]],
    ]);
  });

  // The same identities in every place a reading has free text, on both sides, read and pushed.
  it("carries no email, organization or account id, wherever a name or a reading holds one", () => {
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
          { ...window("reader_5", "Team pool"), resetText: "ask billing@else.example.net" },
          // Japanese sets no space after a name, and a full-width sign is still an address's.
          window("reader_6", "Northwindの週間上限"),
          window("reader_7", "sam＠work.example.org"),
          window("reader_8", "of acct-home-paused"),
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
    const emit = vi.fn();
    const quotas = new ComputerQuotas({
      compose: () =>
        computerQuotas([
          {
            // A paused account has no row, so only the account list knows its id.
            ...home(
              [...HOME, { ...claudeAccount("acct-home-paused", "Personal"), enabled: false }],
              reading(...telling("acct-home-sam")),
            ),
            label: "Builder's Studio MacBook",
          },
          {
            ...computer(
              "mini",
              [claudeAccount("acct-mini-work", "sam@work.example.org")],
              reading(...telling("acct-mini-work")),
            ),
            label: "sam@work.example.org's Mac mini",
          },
        ]),
      ask: () => {},
      emit,
    });
    quotas.changed();
    const read = quotas.read();
    expect(emit.mock.calls).toEqual([[read]]);
    expect(JSON.stringify(read)).not.toMatch(
      /[@＠]|acct-|builder's studio|northwind|credits|keepGoing/i,
    );
    expect(read.computers.map((entry) => entry.label)).toEqual(["Computer 1", "Computer 2"]);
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
          window("reader_5", "Team pool"),
          window("reader_6", "reader_6"),
          window("reader_7", "reader_7"),
          window("reader_8", "reader_8"),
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
    expect(read.computers.map((entry) => entry.reading)).toEqual([
      { status: "known", fetchedAt: READ_AT, providers: rows("Account 1") },
      { status: "known", fetchedAt: READ_AT, providers: rows("Account 3") },
    ]);
  });

  // The plan for issue #461 names Claude accounts by number, whatever their organization is called.
  it("keeps the app's own numbered names when an organization's name sits inside them, read and pushed", () => {
    const co = (computerId: string, accountId: string, left: number): QuotaComputer => ({
      ...computer(
        computerId,
        [claudeAccount(accountId, `${accountId}@example.com`, "Co")],
        reading({
          ...claudeRow(accountId, `${accountId}@example.com`, left),
          detail: "Read for Co",
        }),
      ),
      label: `Co ${computerId}`,
    });
    const emit = vi.fn();
    const quotas = new ComputerQuotas({
      compose: () =>
        computerQuotas([
          { ...co("home", "acct-one", 40), computerId: null },
          co("mini", "acct-two", 73),
        ]),
      ask: () => {},
      emit,
    });
    quotas.changed();
    const read = quotas.read();
    expect(emit.mock.calls).toEqual([[read]]);
    expect(rowsOf(read)).toEqual([
      ["Computer 1", [["Account 1", 40]]],
      ["Computer 2", [["Account 2", 73]]],
    ]);
    expect(JSON.stringify(read)).not.toMatch(/\bCo\b|@|acct-/);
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

  // One email can hold a work seat and a personal plan, two allowances a panel must not merge.
  it("gives two computers' accounts one name only when their email and organization both match", () => {
    const seats = (id: string, ...organizations: string[]) =>
      organizations.map((organization, index) =>
        claudeAccount(`${id}-${index}`, "sam@example.com", organization),
      );
    // The first computer listed is the home, whose accounts keep their own places.
    expect(
      claudeAccountPlaces([
        seats("home", "Work"),
        seats("mini", "Own", "Work"),
        seats("studio", "Work", "Own"),
      ]),
    ).toEqual([["Account 1"], ["Account 2", "Account 1"], ["Account 1", "Account 2"]]);
    // An account that has not said its organization may be either seat.
    expect(
      claudeAccountPlaces([seats("home", "Work"), seats("mini", ""), seats("studio", "")]),
    ).toEqual([["Account 1"], ["Account 2"], ["Account 3"]]);
    // Two alike on one computer cannot be told apart, so neither is taken for the other computer's.
    expect(claudeAccountPlaces([seats("home", "Work"), seats("mini", "Work", "Work")])).toEqual([
      ["Account 1"],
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
    expect(computerQuotas([home(HOME, null)]).computers).toEqual([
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
      homeReadings: {
        vault: {
          list: () => HOME as never,
          identitySync: () => "sam@example.com",
          organizationSync: () => "Builder's Studio",
        },
        quota: { latest: () => homeReading } as never,
        follow: () => {},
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

  // Issue #461: the value updates by itself, so the home's own new reading reaches a panel too.
  it("pushes the home's own new reading, after the windows heard of it", async () => {
    const paths = appPathsFor(scratchDir("computer-quotas-home-"));
    const vault = AccountVault.create(paths, { backends: [], modelsForAccount: () => [] });
    const served = { read: () => undefined, retryDeferred: async () => {} } as never;
    const emit = vi.fn();
    const { homeQuota, homeReadings } = startHomeQuotaReadings({
      paths,
      standIns: {} as never,
      db: freshDatabase(),
      placedWork: { observe: () => {} },
      settings: { allowanceReaderOffers: () => [] } as never,
      own: {
        vault,
        served,
        allowance: ownAllowance(
          { vault, served, readAccount: async () => {} },
          {} as never,
          Date.now,
        ),
        antigravity: { connect: () => {} },
      } as never,
      auth: { catalogModels: () => [] } as never,
      ticker: { now: Date.now },
      step: (_name, run) => run(),
      emit,
      onRefreshed: () => {},
      copies: () => [],
      computers: () => [],
    });
    const quotas = startComputerQuotas({
      ownName: () => "MacBook Pro",
      homeReadings,
      devices: { list: () => [], subscribe: () => () => {} },
      deviceSignIns: { view: () => [], read: () => [] },
      emit,
    });
    expect(rowsOf(quotas.read())).toEqual([["MacBook Pro", "missing"]]);
    await homeQuota.quota.refresh("startup");
    expect(emit.mock.calls.map(([channel]) => channel)).toEqual([
      "inf:quota",
      "inf:quota:computers",
    ]);
    expect(rowsOf(emit.mock.calls[1]?.[1])).toEqual([["MacBook Pro", []]]);
  });
});
