import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { QUOTA_PROVIDERS, type QuotaProviderId } from "./auth";
import {
  claudeQuotaSourceConfigured,
  configureClaudeQuotaSource,
  QUOTA_SOURCE_CACHE_MS,
  QUOTA_SOURCE_MAX_BYTES,
  readClaudeQuotaSource,
} from "./claudeQuotaSource";
import { createQuotaFetcher } from "./fetchQuota";
import type { QuotaHttp } from "./http";

/**
 * A Claude allowance reading supplied from outside (docs/quota.md, "A
 * reading from outside"): the file or program a run's settings name, what
 * counts as a reading, how long one is kept, and that while a source is
 * named it - never the usage endpoint - answers for Claude.
 */

const NOW = Date.parse("2026-11-30T12:00:00Z");
const COMMAND = ["/usr/local/bin/quota-reading", "--json"] as const;
const READING = {
  five_hour: { utilization: 30, resets_at: "2026-11-30T15:00:00Z" },
  seven_day: { utilization: 60, resets_at: "2026-12-04T00:00:00Z" },
};

afterEach(() => {
  configureClaudeQuotaSource(undefined);
  vi.restoreAllMocks();
});

function readingFile(body: unknown, text?: string): string {
  const dir = scratchDir("infinitary-quota-source-");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "claude-usage.json");
  writeFileSync(path, text ?? JSON.stringify(body));
  return path;
}

describe("a Claude reading from a file", () => {
  it("is nothing until a source is named, and then the endpoint's own shape of answer", async () => {
    expect(claudeQuotaSourceConfigured()).toBe(false);
    expect(await readClaudeQuotaSource({ now: () => NOW })).toBeUndefined();

    configureClaudeQuotaSource({ file: readingFile(READING) });
    expect(claudeQuotaSourceConfigured()).toBe(true);
    const outcome = await readClaudeQuotaSource({ now: () => Date.now() });
    expect(outcome?.status).toBe("ok");
    expect(outcome?.windows.map((window) => [window.id, window.percentRemaining])).toEqual([
      ["five_hour", 70],
      ["seven_day", 40],
    ]);
  });

  it("reads the vendor's limits list the same way", async () => {
    configureClaudeQuotaSource({
      file: readingFile({
        limits: [{ group: "session", percent: 10, resets_at: "2099-01-01T00:00:00Z" }],
      }),
    });
    const outcome = await readClaudeQuotaSource({ now: () => Date.now() });
    expect(outcome?.windows).toMatchObject([{ id: "five_hour", percentRemaining: 90 }]);
  });

  it("says it could not read a file that is missing, or that is not a file", async () => {
    configureClaudeQuotaSource({
      file: join(scratchDir("infinitary-quota-source-"), "absent.json"),
    });
    expect(await readClaudeQuotaSource({ now: () => Date.now() })).toEqual({
      status: "unavailable",
      windows: [],
      reason: "quota_source_failed",
    });

    configureClaudeQuotaSource({ file: scratchDir("infinitary-quota-source-") });
    expect((await readClaudeQuotaSource({ now: () => Date.now() }))?.reason).toBe(
      "quota_source_failed",
    );
  });

  it("is not a reading when it holds nothing the reader recognizes, never a zero and never plenty", async () => {
    for (const text of ["not json", "{}", "[]", JSON.stringify({ nimbus_quill: { percent: 5 } })]) {
      configureClaudeQuotaSource({ file: readingFile(undefined, text) });
      expect(await readClaudeQuotaSource({ now: () => Date.now() })).toEqual({
        status: "unavailable",
        windows: [],
        reason: "schema_unrecognized",
      });
    }
  });

  it("refuses a file larger than a reading can be", async () => {
    configureClaudeQuotaSource({
      file: readingFile(
        undefined,
        ` ${"x".repeat(QUOTA_SOURCE_MAX_BYTES)}${JSON.stringify(READING)}`,
      ),
    });
    expect((await readClaudeQuotaSource({ now: () => Date.now() }))?.reason).toBe(
      "quota_source_failed",
    );
  });

  it("is measured when the file was last written, however old that is, and never judged too old", async () => {
    const file = readingFile(READING);
    const wrote = Date.now();
    const old = new Date(wrote - 3 * 24 * 60 * 60 * 1000);
    utimesSync(file, old, old);
    configureClaudeQuotaSource({ file });
    const outcome = await readClaudeQuotaSource({ now: () => wrote });
    expect(outcome?.status).toBe("ok");
    expect(outcome?.measuredAt).toBe(old.getTime());
  });
});

describe("a Claude reading from a program", () => {
  it("runs the program it was given and reads what it prints", async () => {
    configureClaudeQuotaSource({ command: [...COMMAND] });
    const run = vi.fn(async () => JSON.stringify(READING));
    const outcome = await readClaudeQuotaSource({ run, now: () => NOW });
    expect(run).toHaveBeenCalledWith([...COMMAND]);
    expect(outcome?.status).toBe("ok");
    expect(outcome?.windows).toHaveLength(2);
  });

  it("reads a program that fails as a reading that could not be read, with no word of what it said", async () => {
    configureClaudeQuotaSource({ command: [...COMMAND] });
    const outcome = await readClaudeQuotaSource({
      run: async () => {
        throw new Error("sk-ant-should-never-surface");
      },
      now: () => NOW,
    });
    expect(outcome).toEqual({ status: "unavailable", windows: [], reason: "quota_source_failed" });
  });

  it("keeps the answer for a moment, asks once for readers that arrive together, and asks again after", async () => {
    configureClaudeQuotaSource({ command: [...COMMAND] });
    let clock = NOW;
    const run = vi.fn(async () =>
      JSON.stringify({ five_hour: { utilization: run.mock.calls.length * 10 } }),
    );
    const options = { run, now: () => clock };

    const together = await Promise.all([
      readClaudeQuotaSource(options),
      readClaudeQuotaSource(options),
      readClaudeQuotaSource(options),
    ]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(together.map((outcome) => outcome?.windows[0]?.percentRemaining)).toEqual([90, 90, 90]);

    clock += QUOTA_SOURCE_CACHE_MS - 1;
    expect((await readClaudeQuotaSource(options))?.windows[0]?.percentRemaining).toBe(90);
    expect(run).toHaveBeenCalledTimes(1);

    clock += 2;
    expect((await readClaudeQuotaSource(options))?.windows[0]?.percentRemaining).toBe(80);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("forgets the old answer when another source is named", async () => {
    configureClaudeQuotaSource({ command: [...COMMAND] });
    await readClaudeQuotaSource({ run: async () => JSON.stringify(READING), now: () => NOW });
    configureClaudeQuotaSource({ command: ["/usr/local/bin/other"] });
    const other = await readClaudeQuotaSource({
      run: async () => JSON.stringify({ five_hour: { utilization: 99 } }),
      now: () => NOW,
    });
    expect(other?.windows[0]?.percentRemaining).toBe(1);
  });

  it("runs a real program, without a shell, and reads its printout", async () => {
    configureClaudeQuotaSource({
      command: [
        process.execPath,
        "-e",
        `process.stdout.write(JSON.stringify({ five_hour: { utilization: 25 } }))`,
      ],
    });
    const outcome = await readClaudeQuotaSource({ now: () => NOW });
    expect(outcome?.status).toBe("ok");
    expect(outcome?.windows[0]?.percentRemaining).toBe(75);

    configureClaudeQuotaSource({ command: [process.execPath, "-e", "process.exit(3)"] });
    expect((await readClaudeQuotaSource({ now: () => NOW }))?.reason).toBe("quota_source_failed");
  });
});

describe("the sensor with a reading from outside", () => {
  const account = (accountId: string, quotaId: QuotaProviderId) => {
    const entry = QUOTA_PROVIDERS.find((provider) => provider.quotaId === quotaId);
    if (!entry) throw new Error(`no quota provider ${quotaId}`);
    return {
      accountId,
      accountLabel: "Personal",
      quotaId,
      piId: entry.piId,
      providerLabel: entry.label,
    };
  };
  const endpoint: QuotaHttp = async () => ({
    status: 200,
    json: { five_hour: { utilization: 8, resets_at: "2026-11-30T15:00:00Z" } },
  });

  it("answers for Claude without resolving its credential or asking the endpoint, and leaves other providers alone", async () => {
    configureClaudeQuotaSource({ command: [...COMMAND] });
    const resolve = vi.fn(async () => ({ apiKey: "k", usingOAuth: true }));
    const http = vi.fn(endpoint);
    const accepted = vi.fn();
    const read = vi.fn();
    const fetchQuota = createQuotaFetcher({
      auth: {
        accounts: () => [account("acct_claude", "claude"), account("acct_grok", "grok")],
        resolve,
      },
      http: async (url, init) => (url.includes("anthropic") ? http(url, init) : { status: 500 }),
      models: () => [],
      now: () => NOW,
      outsideReading: (now) =>
        readClaudeQuotaSource({ run: async () => JSON.stringify(READING), now: () => now }),
      onAccepted: accepted,
      onReading: read,
    });
    const { snapshot } = await fetchQuota();
    const claude = snapshot.providers.find((provider) => provider.accountId === "acct_claude");
    expect(claude).toMatchObject({ status: "ok", measuredAt: NOW });
    expect(claude?.windows.map((window) => window.percentRemaining)).toEqual([70, 40]);
    expect(http).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalledWith("acct_claude", expect.anything());
    expect(resolve).toHaveBeenCalledWith("acct_grok", { allowPrompt: false });
    // The allowance facts are noted; the vendor did not accept any login.
    expect(read).toHaveBeenCalledWith("acct_claude", claude?.windows);
    expect(accepted).not.toHaveBeenCalledWith("acct_claude", expect.anything());
  });

  it("shows a source that cannot be read as a row that could not be read, not the endpoint's answer", async () => {
    configureClaudeQuotaSource({ command: [...COMMAND] });
    const http = vi.fn(endpoint);
    const read = vi.fn();
    const fetchQuota = createQuotaFetcher({
      auth: {
        accounts: () => [account("acct_claude", "claude")],
        resolve: async () => ({ apiKey: "k", usingOAuth: true }),
      },
      http,
      models: () => [],
      now: () => NOW,
      outsideReading: (now) =>
        readClaudeQuotaSource({
          run: async () => {
            throw new Error("gone");
          },
          now: () => now,
        }),
      onReading: read,
    });
    const { snapshot } = await fetchQuota();
    expect(snapshot.providers[0]).toMatchObject({
      status: "unavailable",
      reason: "quota_source_failed",
      windows: [],
    });
    expect(http).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("asks the endpoint as before when no source is named", async () => {
    const http = vi.fn(endpoint);
    const fetchQuota = createQuotaFetcher({
      auth: {
        accounts: () => [account("acct_claude", "claude")],
        resolve: async () => ({ apiKey: "k", usingOAuth: true }),
      },
      http,
      models: () => [],
      now: () => NOW,
      outsideReading: (now) => readClaudeQuotaSource({ now: () => now }),
    });
    const { snapshot } = await fetchQuota();
    expect(http).toHaveBeenCalledTimes(1);
    expect(snapshot.providers[0]).toMatchObject({ status: "ok" });
  });
});
