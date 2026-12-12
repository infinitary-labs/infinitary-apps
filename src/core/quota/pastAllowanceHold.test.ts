import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { fakeClockEachTest, tick } from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ownAllowance } from "../accounts/ownAccounts";
import { ClaudeAuthBackend } from "../claude/claudeAuth";
import { createNormalizerState, fmEventsFromClaudeMessage } from "../claude/claudeEvents";
import { claudeAvailableModels } from "../claude/claudeModels";
import { absentKeychain } from "../host";
import { appPathsFor } from "../paths";
import { AccountVault } from "../pi/accountVault";
import { startHomeQuota } from "./homeQuota";
import type { QuotaHttp } from "./http";

/**
 * Keep going on credits off means no work past the included allowance,
 * whatever the provider allows (docs/quota.md, "Keep going on credits").
 * Reported: a Claude account with extra usage switched on at the provider
 * kept serving the crew past its five-hour allowance while its switch was
 * off, and the provider billed the overage. Real parts: the Claude account
 * backend over a stand-in sign-in store, the account vault, the home's
 * allowance readings with the client's pushed reading. Stand-ins: the
 * vendor's usage answer (the recorded fixture's shape) and the clock.
 */

const vendor = vi.hoisted(() => ({
  http: undefined as unknown as (url: string, init: unknown) => Promise<unknown>,
}));
vi.mock("./http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./http")>();
  return {
    ...actual,
    createQuotaHttp: () => (url: string, init: unknown) => vendor.http(url, init),
  };
});

fakeClockEachTest();

const ACCOUNT = "acct_claude";
const FIXTURES = join(__dirname, "../../../tests/fixtures/quota-credits");
const read = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
/** The client's pushed reading on extra usage: its session window refused, overage answering. */
const ON_EXTRA_USAGE = read("claude-rate-limit-on-extra-usage.json");
/** That reading's session reset, in milliseconds. */
const SESSION_RESET = ON_EXTRA_USAGE.rate_limit_info.resetsAt * 1000;
const START = SESSION_RESET - 2 * 60 * 60_000;

/**
 * The vendor's usage answer: the session window at `session` percent used
 * until `SESSION_RESET`, and extra usage switched on at the provider with a
 * little of its monthly limit used.
 */
const reading = { session: 40 };
const usage: QuotaHttp = async () => {
  const json = read("claude-usage.json");
  const resets = new Date(SESSION_RESET).toISOString();
  json.five_hour = { ...json.seven_day, utilization: reading.session, resets_at: resets };
  json.limits.push({
    kind: "session",
    group: "session",
    percent: reading.session,
    severity: "normal",
    resets_at: resets,
    scope: null,
    is_active: true,
  });
  json.extra_usage = {
    ...json.extra_usage,
    is_enabled: true,
    monthly_limit: 50000,
    used_credits: 1500,
    utilization: 3,
    currency: "USD",
  };
  return { status: 200, json };
};

function writeStore(home: string) {
  mkdirSync(join(home, ".claude"), { recursive: true });
  const written = Date.now() / 1000;
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      oauthAccount: {
        accountUuid: "uuid-a",
        organizationUuid: "org-a",
        emailAddress: "first@example.invalid",
      },
    }),
  );
  writeFileSync(
    join(home, ".claude", ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "stand-in-token-a",
        refreshToken: "stand-in-refresh-a",
        expiresAt: Date.now() + 30 * 24 * 3600_000,
        subscriptionType: "max",
      },
    }),
  );
  utimesSync(join(home, ".claude.json"), written, written);
  utimesSync(join(home, ".claude", ".credentials.json"), written, written);
}

function seedAccount(accountsDir: string) {
  mkdirSync(accountsDir, { recursive: true });
  writeFileSync(
    join(accountsDir, "registry.json"),
    JSON.stringify({
      version: 1,
      accounts: [
        {
          id: ACCOUNT,
          providerId: "anthropic-claude",
          kind: "subscription_oauth",
          label: "Claude",
          enabled: true,
          createdAt: 1,
        },
      ],
      pins: {},
    }),
  );
}

/** The home's vault and allowance, wired as the composition root wires them. */
async function boot() {
  const root = scratchDir("past-allowance-app-");
  const paths = appPathsFor(root);
  seedAccount(paths.accountsDir);
  const vault = AccountVault.create(paths, {
    backends: [
      new ClaudeAuthBackend({
        available: () => true,
        keychain: absentKeychain,
        configDir: () => join(process.env.HOME as string, ".claude"),
        run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      }),
    ],
    modelsForAccount: ({ providerId }) =>
      providerId === "anthropic-claude" ? claudeAvailableModels() : [],
  });
  const served = { read: () => undefined, retryDeferred: async () => {} } as never;
  const allowance = ownAllowance(
    { vault, served, readAccount: async () => {} },
    {
      access: async () => undefined,
      configDir: () => join(process.env.HOME as string, ".claude"),
      keychain: absentKeychain,
      mayAsk: true,
    },
  );
  const homeQuota = startHomeQuota({
    standIns: {},
    db: freshDatabase(),
    own: { vault, served, allowance },
    auth: { catalogModels: () => [] } as never,
    broadcast: () => {},
  });
  const heard: string[] = [];
  vault.onCutOffChange((accountId) => heard.push(accountId));
  await vault.health(ACCOUNT, { refresh: true });
  /** A new reading, and what the composition root does with each (`creditsCards.readHere`). */
  const refresh = async () => {
    await homeQuota.quota.refresh("demand");
    const latest = homeQuota.quota.latest();
    if (latest) homeQuota.noteCredits(latest);
    await tick();
  };
  await refresh();
  return { vault, homeQuota, heard, refresh };
}

type Run = Awaited<ReturnType<typeof boot>>;

/** The client's session on the account says it went past its session window onto extra usage. */
async function onExtraUsage(run: Run) {
  const pushed = fmEventsFromClaudeMessage(ON_EXTRA_USAGE, "task-1", createNormalizerState());
  if (!pushed.rateLimit) throw new Error("the fixture carries no rate limit reading");
  run.homeQuota.recordClaudeRateLimit(ACCOUNT, pushed.rateLimit);
  await run.refresh();
}

describe("an account past its allowance while its provider allows extra usage", () => {
  let savedHome: string | undefined;
  let savedConfigDir: string | undefined;
  beforeEach(() => {
    vi.setSystemTime(START);
    const home = scratchDir("past-allowance-home-");
    savedHome = process.env.HOME;
    savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
    writeStore(home);
    reading.session = 40;
    vendor.http = usage as never;
  });
  afterEach(() => {
    process.env.HOME = savedHome;
    if (savedConfigDir !== undefined) process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  });

  it("holds the account until its session resets when its switch is off", async () => {
    const run = await boot();
    expect(run.vault.cutOff(ACCOUNT)).toBeUndefined();

    reading.session = 100;
    await onExtraUsage(run);

    expect(run.vault.cutOff(ACCOUNT)).toMatchObject({
      class: "no_headroom",
      resetsAt: SESSION_RESET,
    });
    // Crew delivery and the first mate's seat hear the hold at once.
    expect(run.heard).toEqual([ACCOUNT]);

    // A reading still past the allowance keeps the one hold.
    await run.refresh();
    expect(run.vault.cutOff(ACCOUNT)?.class).toBe("no_headroom");
    expect(run.heard).toEqual([ACCOUNT]);

    vi.setSystemTime(SESSION_RESET + 1);
    expect(run.vault.cutOff(ACCOUNT)).toBeUndefined();
  });

  it("holds an account the session says answers on extra usage before its reading shows the session spent", async () => {
    const run = await boot();
    reading.session = 97;
    await onExtraUsage(run);
    expect(run.vault.cutOff(ACCOUNT)).toMatchObject({
      class: "no_headroom",
      resetsAt: SESSION_RESET,
    });
  });

  // The captain's Try again sets the account to go by its provider's answers,
  // and a provider allowing extra usage never refuses: the session's own word
  // that it answers on extra usage still holds the account.
  it("holds the account again after the captain's Try again while its session answers on extra usage", async () => {
    const run = await boot();
    reading.session = 100;
    await onExtraUsage(run);
    expect(run.vault.cutOff(ACCOUNT)?.class).toBe("no_headroom");

    run.vault.tryPastSpent(ACCOUNT);
    await tick();
    expect(run.vault.cutOff(ACCOUNT)).toBeUndefined();

    await onExtraUsage(run);
    expect(run.vault.cutOff(ACCOUNT)).toMatchObject({
      class: "no_headroom",
      resetsAt: SESSION_RESET,
    });
  });

  it("keeps serving on extra usage when the captain turned the switch on", async () => {
    const run = await boot();
    run.vault.setKeepGoingOnCredits(ACCOUNT, true);
    reading.session = 100;
    await onExtraUsage(run);
    expect(run.vault.cutOff(ACCOUNT)).toBeUndefined();
    expect(run.heard).toEqual([]);
  });
});
