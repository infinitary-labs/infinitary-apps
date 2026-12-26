import { type AccountView, accountViewSchema } from "@shared/accounts";
import { panelNamer } from "@shared/panelSignIns";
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
import { type ClaudeNames, panelSignInNames, stampPanelAccountLabels } from "./panelAccountLabels";

/**
 * The ask (issue #461): a panel reads the subscription limits of the main
 * computer and every paired one, a computer with none says why instead of
 * zero, and no email, organization, account id or credits reaches the panel.
 */

const READ_AT = 1_797_840_000_000;
const RESETS_AT = READ_AT + 2 * 3_600_000;

/** A Claude account as a vault keeps it: labelled with the email its client reports. */
const claudeAccount = (id: string, label: string): AccountView =>
  accountViewSchema.parse({
    id,
    providerId: CLAUDE_PROVIDER_ID,
    kind: "subscription_oauth",
    label,
    ...(label.includes("@") ? { identity: label } : {}),
    organization: "Builder's Studio",
    enabled: true,
    connected: true,
    pinned: false,
    createdAt: READ_AT,
  });

/** A Claude row as a computer sends it, named by the computer's own places, which the home must not show. */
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
  here: HOME.length,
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

  it("carries no email, organization, account id or credits, wherever the reading holds one", () => {
    const accounts = [claudeAccount("acct-mini-work", "sam@work.example.org")];
    const quotas = compose(
      computer(
        "mini",
        accounts,
        reading(
          claudeRow("acct-mini-work", "sam@work.example.org", 73),
          {
            provider: "codex",
            label: "Codex",
            accountId: "acct-mini-codex",
            accountLabel: "someone@else.example.net",
            status: "not_measured",
            stale: false,
            detail: "No usage for sam@work.example.org",
            windows: [],
          },
          {
            provider: "openrouter",
            label: "OpenRouter",
            accountId: "acct-mini-router",
            accountLabel: "Team key",
            status: "error",
            stale: false,
            detail: "The reader said billing@else.example.net has no plan",
            windows: [],
          },
        ),
      ),
    );
    const said = JSON.stringify(quotas);
    expect(said).not.toMatch(/@/);
    expect(said).not.toMatch(/acct-|Builder's Studio|credits|keepGoing/i);
    const there = quotas.computers[1]?.reading;
    expect(there?.status === "known" && there.providers.slice(1)).toEqual([
      {
        provider: "codex",
        label: "Codex",
        status: "not_measured",
        stale: false,
        detail: "No usage for Account 2",
        windows: [],
      },
      {
        provider: "openrouter",
        label: "OpenRouter",
        accountLabel: "Team key",
        status: "error",
        stale: false,
        windows: [],
      },
    ]);
    // The name in the sentence is the one every other line about that account uses.
    expect(panelNamer(namesFor(accounts).signIns)("sam@work.example.org")).toBe("Account 2");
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
