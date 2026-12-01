import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { QUOTA_PROVIDERS } from "../quota/auth";
import { configureClaudeQuotaSource } from "../quota/claudeQuotaSource";
import { createQuotaFetcher } from "../quota/fetchQuota";
import type { ProviderOutcome } from "../quota/outcome";
import { type CachedQuota, QUOTA_SOURCE_DOWN, type QuotaView } from "../quota/quotaSource";
import { configureClaudeSetupToken, readSetupToken } from "./claudeSetupToken";
import {
  claudeOutsideReading,
  claudeTokenPoolConfigured,
  configureClaudeTokenPool,
  headroomOf,
  pickPoolToken,
  poolQuotaReading,
  runSettingsRows,
} from "./claudeTokenPool";

/**
 * A pool of setup tokens (docs/claude-client.md, "A pool of setup tokens"):
 * a turn runs on the token whose account has the most allowance left,
 * according to the quota source, and never waits on that source. Every token
 * here is a made-up string in a scratch file.
 */

const NOW = Date.parse("2026-12-01T12:00:00Z");
const TOKENS = {
  mel: "sk-ant-oat01-pool-mel-not-a-real-token-1111111111",
  shared: "sk-ant-oat01-pool-shared-not-a-real-token-2222222222",
  third: "sk-ant-oat01-pool-third-not-a-real-token-3333333333",
} as const;

const left = (...percent: number[]): ProviderOutcome => ({
  status: "ok",
  windows: percent.map((percentRemaining, index) => ({
    id: `w${index}`,
    label: `Window ${index}`,
    percentRemaining,
  })),
  measuredAt: NOW,
});

const unmetered: ProviderOutcome = {
  status: "unavailable",
  windows: [],
  reason: QUOTA_SOURCE_DOWN,
};

/** A quota source standing in: what each account reads as. An account not named reads unmetered. */
function quotaOf(
  readings: Record<string, ProviderOutcome | QuotaView>,
): CachedQuota & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async view(account) {
      asked.push(account);
      const reading = readings[account] ?? unmetered;
      return "outcome" in reading ? reading : { outcome: reading, stale: false };
    },
  };
}

function tokenFiles(): Record<keyof typeof TOKENS, string> {
  const dir = scratchDir("infinitary-token-pool-");
  mkdirSync(dir, { recursive: true });
  const files = {} as Record<keyof typeof TOKENS, string>;
  for (const name of Object.keys(TOKENS) as Array<keyof typeof TOKENS>) {
    files[name] = join(dir, `${name}@example.com.token`);
    // A token saved from a wrapped terminal ends in a newline.
    writeFileSync(files[name], `${TOKENS[name]}\n`, { mode: 0o600 });
  }
  return files;
}

afterEach(() => {
  configureClaudeTokenPool(undefined);
  configureClaudeQuotaSource(undefined);
  configureClaudeSetupToken(undefined);
  vi.restoreAllMocks();
});

describe("how much a reading leaves", () => {
  it("is the share left in the window that stops the account first", () => {
    expect(headroomOf(left(80, 20, 55))).toBe(20);
    expect(headroomOf(left(0))).toBe(0);
  });

  it("is nothing known when the reading is none: unmetered is not plenty and not spent", () => {
    expect(headroomOf(unmetered)).toBeUndefined();
    expect(headroomOf({ status: "ok", windows: [] })).toBeUndefined();
    expect(headroomOf({ status: "auth_required", windows: [] })).toBeUndefined();
  });
});

describe("which token a turn runs on", () => {
  function pool(
    order: Array<keyof typeof TOKENS>,
    readings: Record<string, ProviderOutcome | QuotaView>,
  ) {
    const files = tokenFiles();
    const quota = quotaOf(readings);
    configureClaudeTokenPool({
      tokens: order.map((name) => ({ account: `${name}@example.com`, file: files[name] })),
      quota,
    });
    return { files, quota };
  }

  it("is the one with the most allowance left, by the window that binds it", async () => {
    pool(["mel", "shared"], {
      "mel@example.com": left(90, 15),
      "shared@example.com": left(50, 60),
    });
    const pick = await pickPoolToken();
    expect(pick?.account).toBe("shared@example.com");
    expect(pick?.token).toBe(TOKENS.shared);
  });

  it("passes over an account that is spent while another has anything left", async () => {
    pool(["mel", "shared"], {
      "mel@example.com": left(0, 100),
      "shared@example.com": left(3),
    });
    expect((await pickPoolToken())?.account).toBe("shared@example.com");
  });

  it("still picks one when every account is spent, the one that comes back soonest by most left", async () => {
    pool(["mel", "shared"], { "mel@example.com": left(0), "shared@example.com": left(0) });
    expect((await pickPoolToken())?.account).toBe("mel@example.com");
  });

  it("puts an unmetered account after one known to have allowance and before one known to be spent", async () => {
    pool(["mel", "shared", "third"], {
      "mel@example.com": left(0),
      "shared@example.com": unmetered,
      "third@example.com": left(8),
    });
    expect((await pickPoolToken())?.account).toBe("third@example.com");

    configureClaudeTokenPool(undefined);
    pool(["mel", "shared"], { "mel@example.com": left(0), "shared@example.com": unmetered });
    expect((await pickPoolToken())?.account).toBe("shared@example.com");
  });

  it("falls back to the first token in the settings' order when nothing can be read", async () => {
    pool(["third", "mel", "shared"], {});
    expect((await pickPoolToken())?.account).toBe("third@example.com");
  });

  it("uses the settings' order alone when no quota source is named", async () => {
    const files = tokenFiles();
    configureClaudeTokenPool({
      tokens: [
        { account: "shared@example.com", file: files.shared },
        { account: "mel@example.com", file: files.mel },
      ],
    });
    expect((await pickPoolToken())?.account).toBe("shared@example.com");
  });

  it("skips a token file that cannot be read or holds no token, and has none when none can", async () => {
    const files = tokenFiles();
    const empty = join(scratchDir("infinitary-token-pool-"), "empty.token");
    mkdirSync(join(empty, ".."), { recursive: true });
    writeFileSync(empty, "not a token\n");
    configureClaudeTokenPool({
      tokens: [
        { account: "gone@example.com", file: join(files.mel, "..", "missing.token") },
        { account: "empty@example.com", file: empty },
        { account: "mel@example.com", file: files.mel },
      ],
      quota: quotaOf({ "mel@example.com": left(10) }),
    });
    expect((await pickPoolToken())?.account).toBe("mel@example.com");

    configureClaudeTokenPool({
      tokens: [{ account: "gone@example.com", file: join(files.mel, "..", "missing.token") }],
    });
    expect(await pickPoolToken()).toBeUndefined();
  });

  it("asks the quota source for each readable token's account and nothing else", async () => {
    const { quota } = pool(["mel", "shared"], {});
    await pickPoolToken();
    expect([...quota.asked].sort()).toEqual(["mel@example.com", "shared@example.com"]);
  });

  it("hands the pick to the client as the setup token a session runs on", async () => {
    pool(["mel", "shared"], {
      "mel@example.com": left(10),
      "shared@example.com": left(70),
    });
    expect(claudeTokenPoolConfigured()).toBe(true);
    expect(await readSetupToken()).toBe(TOKENS.shared);
  });

  it("is the setup token command's way in only when no pool is named", async () => {
    expect(claudeTokenPoolConfigured()).toBe(false);
    configureClaudeSetupToken(["/usr/bin/security", "-w"]);
    const printed = "sk-ant-oat01-command-not-a-real-token-4444444444";
    expect(await readSetupToken({ run: async () => printed })).toBe(printed);
  });

  it("never writes a token's value to a log", async () => {
    const written = [
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    pool(["mel", "shared"], { "mel@example.com": left(10), "shared@example.com": left(70) });
    await pickPoolToken();
    await poolQuotaReading();
    const text = written
      .flatMap((spy) => spy.mock.calls)
      .flat()
      .map(String)
      .join("\n");
    for (const token of Object.values(TOKENS)) expect(text).not.toContain(token);
  });
});

describe("the row for the account the pool is on", () => {
  it("is the reading the pick was made on, with the age it carries", async () => {
    const files = tokenFiles();
    const aged: QuotaView = {
      outcome: { ...left(40), measuredAt: NOW - 45 * 60_000 },
      ageMs: 45 * 60_000,
      stale: true,
    };
    configureClaudeTokenPool({
      tokens: [{ account: "mel@example.com", file: files.mel }],
      quota: quotaOf({ "mel@example.com": aged }),
    });
    const reading = await poolQuotaReading();
    expect(reading?.status).toBe("ok");
    expect(reading?.measuredAt).toBe(NOW - 45 * 60_000);
  });

  it("is nothing when no pool is named, so the row reads as it did before", async () => {
    expect(await poolQuotaReading()).toBeUndefined();
  });

  it("is a reading that says it is unmetered, not a zero, when the source is down", async () => {
    const files = tokenFiles();
    configureClaudeTokenPool({
      tokens: [{ account: "mel@example.com", file: files.mel }],
      quota: quotaOf({}),
    });
    expect(await poolQuotaReading()).toMatchObject({
      status: "unavailable",
      reason: QUOTA_SOURCE_DOWN,
    });
  });
});

describe("the allowance row while a pool is named", () => {
  const claudeAccount = () => {
    const entry = QUOTA_PROVIDERS.find((provider) => provider.quotaId === "claude");
    if (!entry) throw new Error("no quota provider claude");
    return {
      accountId: "acct_claude",
      accountLabel: "Personal",
      quotaId: entry.quotaId,
      piId: entry.piId,
      providerLabel: entry.label,
    };
  };

  it("is read from the snapshot, never from the usage endpoint and never with a credential", async () => {
    const files = tokenFiles();
    configureClaudeTokenPool({
      tokens: [{ account: "mel@example.com", file: files.mel }],
      quota: quotaOf({ "mel@example.com": left(35, 80) }),
    });
    const vendor = vi.fn(async () => ({ status: 200, json: {} }));
    const resolve = vi.fn(async () => ({ apiKey: "k", usingOAuth: true }));
    const fetchQuota = createQuotaFetcher({
      auth: { accounts: () => [claudeAccount()], resolve },
      http: vendor,
      models: () => [],
      now: () => NOW,
      outsideReading: (now) => claudeOutsideReading(now),
    });
    const { snapshot } = await fetchQuota();
    expect(snapshot.providers[0]).toMatchObject({ status: "ok", measuredAt: NOW });
    expect(snapshot.providers[0]?.windows.map((window) => window.percentRemaining)).toEqual([
      35, 80,
    ]);
    expect(vendor).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("stays a row that reads unmetered when the snapshot is down, and still never asks the vendor", async () => {
    const files = tokenFiles();
    configureClaudeTokenPool({
      tokens: [{ account: "mel@example.com", file: files.mel }],
      quota: quotaOf({}),
    });
    const vendor = vi.fn(async () => ({ status: 200, json: {} }));
    const fetchQuota = createQuotaFetcher({
      auth: {
        accounts: () => [claudeAccount()],
        resolve: async () => ({ apiKey: "k", usingOAuth: true }),
      },
      http: vendor,
      models: () => [],
      now: () => NOW,
      outsideReading: (now) => claudeOutsideReading(now),
    });
    const { snapshot } = await fetchQuota();
    expect(snapshot.providers[0]).toMatchObject({
      status: "unavailable",
      reason: QUOTA_SOURCE_DOWN,
    });
    expect(vendor).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", () => join(scratchDir("infinitary-token-pool-"), "gone.token"), undefined],
    ["malformed", undefined, "not a setup token at all"],
  ] as const)("never asks the vendor when every token file is %s", async (_kind, gone, text) => {
    const file =
      gone?.() ??
      (() => {
        const path = join(scratchDir("infinitary-token-pool-"), "bad.token");
        writeFileSync(path, text ?? "");
        return path;
      })();
    mkdirSync(join(file, ".."), { recursive: true });
    configureClaudeTokenPool({
      tokens: [{ account: "mel@example.com", file }],
      quota: quotaOf({ "mel@example.com": left(35, 80) }),
    });
    const vendor = vi.fn(async () => ({ status: 200, json: {} }));
    const resolve = vi.fn(async () => ({ apiKey: "k", usingOAuth: true }));
    const fetchQuota = createQuotaFetcher({
      auth: { accounts: () => [claudeAccount()], resolve },
      http: vendor,
      models: () => [],
      now: () => NOW,
      outsideReading: (now) => claudeOutsideReading(now),
    });
    const { snapshot } = await fetchQuota();
    expect(snapshot.providers[0]).toMatchObject({ status: "ok", measuredAt: NOW });
    expect(vendor).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("leaves the reading from a file or a program to the source that names it when no pool is named", async () => {
    expect(await claudeOutsideReading(NOW)).toBeUndefined();
    configureClaudeQuotaSource({ file: join(scratchDir("infinitary-token-pool-"), "gone.json") });
    expect((await claudeOutsideReading(NOW))?.reason).toBe("quota_source_failed");
  });
});

describe("the rows a run's settings file gives Settings", () => {
  afterEach(() => {
    configureClaudeTokenPool(undefined);
    configureClaudeSetupToken(undefined);
  });

  it("is one row for each pooled token, never merged, none pinned", async () => {
    const files = tokenFiles();
    configureClaudeTokenPool({
      tokens: [
        { account: "mel@example.com", file: files.mel },
        { account: "shared@example.com", file: files.shared },
      ],
    });
    const rows = await runSettingsRows();
    expect(rows?.map((row) => row.name)).toEqual(["mel@example.com", "shared@example.com"]);
    expect(rows?.every((row) => row.origin === "run-settings" && !row.pinned)).toBe(true);
    expect(new Set(rows?.map((row) => row.id)).size).toBe(2);
    expect(JSON.stringify(rows)).not.toContain(TOKENS.mel);
  });

  it("is one row for the program a run names, and none when it names nothing", async () => {
    expect(await runSettingsRows()).toBeUndefined();
    configureClaudeSetupToken(["/bin/token"]);
    const rows = await runSettingsRows();
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({ source: "program", origin: "run-settings", pinned: true });
  });
});
