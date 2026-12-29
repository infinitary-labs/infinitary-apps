import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { expect, it, vi } from "vitest";
import { seedAccountRegistry, seedAccountStore } from "../../../../tests/e2e/accountFixtures";
import {
  claudeDefaultStore,
  claudeHomeWithCredential,
  rewrittenClaudeHome,
} from "../../../../tests/e2e/mockClaudeClient";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { ownAllowance } from "../../accounts/ownAccounts";
import { asAView } from "../../askedFromAView";
import { ClaudeAuthBackend } from "../../claude/claudeAuth";
import * as claudeCli from "../../claude/claudeCli";
import type { ReadLocalClaudeSetup } from "../../claude/claudeLocalSetup";
import * as claudeLocalSetup from "../../claude/claudeLocalSetup";
import { readClaudeStore } from "../../claude/claudeQuota";
import { acquireSessionLease } from "../../claude/claudeStoreLease";
import * as claudeUsage from "../../claude/claudeUsageRead";
import { askClaudeUsage, CLAUDE_USAGE_READ } from "../../claude/claudeUsageRead";
import type { HostKeychain } from "../../host";
import { createAccountStore } from "../../models/accountStore";
import { createQuotaFetcher } from "../fetchQuota";
import { LOCAL_CLAUDE_UNMETERED } from "../outcome";
import { PushedQuotaStore } from "../pushedQuota";
import { readClientAllowance, usesClientMeter } from "./claudeClient";

const record = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../tests/fixtures/quota-credits/claude-usage.json"),
    "utf8",
  ),
);

// docs/quota.md: the installed client's idle read serves the remote meter without competing with a session.
it("reads the account’s client windows only while the store is free", async () => {
  const model = record.limits.find((row: { kind: string }) => row.kind === "weekly_scoped");
  const dir = scratchDir("client-allowance-");
  const reads: (string | undefined)[] = [];
  const fetch = createQuotaFetcher({
    now: () => Date.parse("2026-11-16T12:00:00Z"),
    auth: {
      accounts: () => [
        {
          accountId: "claude",
          accountLabel: "Work",
          quotaId: "claude",
          piId: "anthropic-claude",
          providerLabel: "Claude",
        },
      ],
      resolve: async () => ({
        usingOAuth: true,
        clientUsage: (now) =>
          readClientAllowance(dir, now, (options) =>
            askClaudeUsage({
              ...options,
              cwd: dir,
              env: { HOME: dir },
              network: async () => ({}),
              factory: ({ options }) => ({
                [CLAUDE_USAGE_READ]: async () => {
                  reads.push(options.env?.CLAUDE_CONFIG_DIR);
                  return {
                    session: {
                      total_cost_usd: 0,
                      total_api_duration_ms: 0,
                      total_duration_ms: 0,
                      total_lines_added: 0,
                      total_lines_removed: 0,
                      model_usage: {},
                    },
                    subscription_type: "max",
                    rate_limits_available: true,
                    behaviors: null,
                    rate_limits: {
                      seven_day: record.seven_day,
                      model_scoped: [
                        {
                          display_name: model.scope.model.display_name,
                          utilization: model.percent,
                          resets_at: model.resets_at,
                        },
                      ],
                    },
                  };
                },
                close: () => {},
              }),
            }),
          ),
      }),
    },
    http: async () => {
      throw new Error("The client owns this request");
    },
    models: () => [],
  });
  const read = async () => (await fetch("demand")).snapshot.providers[0];
  const release = await acquireSessionLease(dir);
  try {
    expect(await read()).toMatchObject({ status: "unavailable", windows: [] });
  } finally {
    release();
  }
  expect(await read()).toMatchObject({
    status: "ok",
    plan: "max",
    windows: [
      { id: "model:fable", percentRemaining: 34 },
      { id: "seven_day", percentRemaining: 39 },
    ],
  });
  expect(reads).toEqual([dir]);
});

function statusAnswer(subscriptionType: string) {
  const status = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" };
  return { code: 0, stdout: JSON.stringify({ ...status, subscriptionType }), stderr: "" };
}

it("checks the same local command on each idle read and stops asking for usage on a work plan", async () => {
  const dir = scratchDir("local-allowance-");
  const executable = join(dir, "stand-in");
  const run = vi.fn<claudeCli.RunClaude>().mockResolvedValueOnce(statusAnswer("max"));
  const ask = vi.fn(async () => ({ planWindows: true, limits: { seven_day: record.seven_day } }));
  const setup = {
    access: { env: { ANTHROPIC_BASE_URL: "https://gateway.example" } },
    ownSettings: false,
    env: { ANTHROPIC_CUSTOM_HEADERS: "X-Team-Id: platform" },
  };
  const readSetup = vi.fn<ReadLocalClaudeSetup>(async () => setup);
  const local = { executable, run, readSetup };
  const read = () => readClientAllowance(dir, Date.parse("2026-11-16T12:00:00Z"), ask, local);
  const release = await acquireSessionLease(dir);
  try {
    expect((await read()).status).toBe("unavailable");
    const busy = await readClientAllowance(dir, Date.now(), ask, { ...local, unmetered: true });
    expect(busy).toEqual({ status: "not_measured", windows: [], reason: LOCAL_CLAUDE_UNMETERED });
    expect(readSetup).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  } finally {
    release();
  }
  expect((await read()).status).toBe("ok");
  expect(ask).toHaveBeenCalledWith({
    configDir: dir,
    utilityQos: true,
    executable,
    settings: setup.access,
    env: setup.env,
  });
  for (const status of [
    statusAnswer("enterprise"),
    { code: 1, stdout: JSON.stringify({ loggedIn: false }), stderr: "" },
    { code: 0, stdout: "unrecognized", stderr: "" },
  ]) {
    run.mockResolvedValueOnce(status);
    expect(await read()).toEqual({
      status: "not_measured",
      windows: [],
      reason: LOCAL_CLAUDE_UNMETERED,
    });
  }
  readSetup.mockRejectedValueOnce(new Error("private"));
  expect((await read()).status).toBe("not_measured");
  const args = ["--setting-sources=", "auth", "status", "--json"];
  const env = { ...setup.access.env, ...setup.env };
  expect(run.mock.calls).toEqual(Array(4).fill([args, dir, { executable, env }]));
  expect(ask).toHaveBeenCalledTimes(1);
});

// #1682 review of the hooks fix: a replaced settings file's headers were written on command lines.
it("reads the usage of a replaced settings file without naming what it holds", async () => {
  const dir = scratchDir("local-allowance-");
  const access = {
    env: { ANTHROPIC_CUSTOM_HEADERS: "X-Team-Id: rivet-team" },
    overridden: true as const,
  };
  let handed: unknown;
  const run = vi.fn<claudeCli.RunClaude>(async ([, file = ""]) => {
    handed = JSON.parse(readFileSync(file, "utf8"));
    return statusAnswer("max");
  });
  const ask = vi.fn(async () => ({ planWindows: true, limits: { seven_day: record.seven_day } }));
  const readSetup: ReadLocalClaudeSetup = async () => ({ access, ownSettings: false, env: {} });
  const local = { executable: join(dir, "stand-in"), run, readSetup };
  expect((await readClientAllowance(dir, Date.now(), ask, local)).status).toBe("ok");
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ settings: access }));
  expect(handed).toEqual({ env: access.env });
  expect(JSON.stringify(run.mock.calls[0]?.[0])).not.toContain("rivet-team");
});

// docs/quota.md: only the attended Mac's own window may ask macOS about the allowance.
it("offers the client fallback only for remote or unattended Mac reads", () => {
  for (const platform of ["darwin", "linux", "win32"] as const)
    for (const present of [true, false, undefined]) {
      const read = () =>
        usesClientMeter(present === undefined ? undefined : () => present, platform);
      expect(read()).toBe(platform === "darwin" && present !== true);
      expect(asAView(read, { view: "studio" })).toBe(platform === "darwin");
    }
});

function seedMeterAccount(home: string) {
  const id = "acct_claude_personal";
  seedAccountStore(home, CLAUDE_PROVIDER_ID, id);
  seedAccountRegistry(home, [
    {
      id,
      providerId: CLAUDE_PROVIDER_ID,
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: 1,
    },
  ]);
  return id;
}

it.each([true, false])(
  "keeps a local setup on its command alone even after a limit refusal (mayAsk: %s)",
  async (mayAsk) => {
    const home = scratchDir("local-meter-");
    const id = seedMeterAccount(home);
    const dir = claudeDefaultStore(home);
    const configDir = () => dir;
    const executable = join(home, "stand-in");
    const other = vi.fn((): never => {
      throw new Error("Only the selected local command may answer");
    });
    const keychain = { findGenericPassword: other, readGenericPassword: other };
    const backend = new ClaudeAuthBackend({ configDir, keychain, available: () => true });
    const local = { via: "local-claude" as const, executable };
    const binding = vi.spyOn(backend, "binding").mockReturnValue(local);
    const store = createAccountStore(
      { accountsDir: join(home, "accounts") },
      { backends: [backend], claudeConfigDir: configDir, packaged: false, rail: "home" },
    );
    vi.spyOn(store.vault, "renew").mockImplementation(other);
    vi.spyOn(store.vault, "allowanceReader").mockImplementation(other);
    vi.spyOn(store.vault, "noteCredentialRead").mockImplementation(other);
    const at = Date.parse("2026-11-16T12:00:00Z");
    const allowance = ownAllowance(
      store,
      { configDir, keychain, mayAsk, access: other, clientUsage: other, reader: other },
      () => at,
    );
    const words = allowance.pushedWords(new PushedQuotaStore());
    const refresh = allowance.sensor({ http: other, overlay: words.overlay });
    const read = async (reason = "demand") => (await refresh(reason)).snapshot.providers[0];
    using _setup = vi
      .spyOn(claudeLocalSetup, "readLocalClaudeSetup")
      .mockResolvedValue({ access: {}, ownSettings: false, env: {} });
    using run = vi
      .spyOn(claudeCli, "runClaude")
      .mockResolvedValueOnce(statusAnswer("pro"))
      .mockResolvedValueOnce(statusAnswer("max"))
      .mockResolvedValue(statusAnswer("enterprise"));
    using ask = vi.spyOn(claudeUsage, "askClaudeUsage").mockResolvedValue({
      planWindows: true,
      limits: { seven_day: record.seven_day },
    });
    expect(await read()).toMatchObject({ status: "ok" });
    expect(allowance.sensedLeft(id)).toBe(39);
    expect(ask).toHaveBeenCalledWith({
      configDir: dir,
      utilityQos: true,
      executable,
      settings: {},
      env: {},
    });
    binding.mockReturnValue({ via: "local-claude" });
    expect(await read("interval")).toMatchObject({ reason: LOCAL_CLAUDE_UNMETERED, windows: [] });
    expect(allowance.sensedLeft(id)).toBeUndefined();
    binding.mockReturnValue(local);
    expect(await read("interval")).toMatchObject({ status: "ok" });
    expect(allowance.sensedLeft(id)).toBe(39);
    expect(await read()).toMatchObject({ status: "not_measured", windows: [] });
    expect(allowance.sensedLeft(id)).toBeUndefined();
    expect(allowance.sensedRoom(id)).toBeUndefined();
    await allowance.limitRefused(id, () => null);
    words.rateLimit(
      id,
      { windowId: "five_hour", status: "rejected", resetsAt: at + 1000 },
      vi.fn(),
    );
    expect(await read("pushed")).toMatchObject({
      windows: [{ id: "five_hour", percentRemaining: 0 }],
    });
    expect(run).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenCalledWith(["--setting-sources=", "auth", "status", "--json"], dir, {
      executable,
      env: {},
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(other).not.toHaveBeenCalled();
  },
);

async function accountMeter(
  source: "keychain" | "file",
  state: "held" | "cold" | "changed",
  remote: boolean,
) {
  const home = scratchDir("held-meter-");
  const dir = claudeDefaultStore(home);
  seedMeterAccount(home);
  let changed = false;
  const calls: string[] = [];
  const keychain: HostKeychain = {
    findGenericPassword: async () =>
      source === "file"
        ? { kind: "absent" }
        : { kind: "found", modifiedAt: changed ? "20261116120100Z" : "20261116120000Z" },
    readGenericPassword: async (query) => {
      calls.push(query.interactive ? "prompt" : "value");
      return {
        kind: "value",
        value: JSON.stringify({
          claudeAiOauth: { accessToken: changed ? "second-token" : "first-token" },
        }),
      };
    },
  };
  if (source === "file") claudeHomeWithCredential("first-token", Date.parse("2100-01-01"))(home);
  if (state !== "cold") {
    expect((await readClaudeStore(dir, { keychain })).state).toBe("present");
    calls.length = 0;
  }
  if (state === "changed") {
    changed = true;
    if (source === "file") rewrittenClaudeHome(home);
  }
  const configDir = () => dir;
  const store = createAccountStore(
    { accountsDir: join(home, "accounts") },
    {
      backends: [new ClaudeAuthBackend({ configDir, keychain, available: () => true })],
      claudeConfigDir: configDir,
      packaged: false,
      rail: "home",
    },
  );
  // Isolate the two reasons not to prompt: a paired window while someone is
  // at the Mac, or the first mate's own request while nobody is there.
  const atHome = () => remote;
  const allowance = ownAllowance(store, {
    access: async () => undefined,
    configDir,
    keychain,
    mayAsk: true,
    clientUsage: (folder) =>
      usesClientMeter(atHome, "darwin")
        ? (now) =>
            readClientAllowance(folder, now, async () => {
              calls.push("client");
              return { planWindows: true, limits: { seven_day: record.seven_day } };
            })
        : undefined,
  });
  const refresh = allowance.sensor({
    http: async (_url, request) => {
      calls.push(request.headers?.Authorization === "Bearer first-token" ? "held" : "wrong login");
      return { status: 200, json: record };
    },
  });
  return { dir, calls, refresh };
}

// docs/quota.md: a remote Retry has no more permission than an unattended tick.
// The held login needs no exclusive store access, unlike the client's fallback.
it("uses only a still-current held login before the idle client, even during a session", async () => {
  for (const source of ["keychain", "file"] as const)
    for (const state of ["held", "cold", "changed"] as const)
      for (const remote of [true, false])
        for (const busy of [true, false])
          for (const reason of ["demand", "interval"]) {
            // A changed stamp invalidates the held value, so each case needs its own store.
            const { dir, calls, refresh } = await accountMeter(source, state, remote);
            const release = busy ? await acquireSessionLease(dir) : undefined;
            try {
              const result = await (remote
                ? asAView(() => refresh(reason), { view: "studio" })
                : refresh(reason));
              const row = result.snapshot.providers[0];
              const expected = state === "held" ? ["held"] : busy ? [] : ["client"];
              const label = JSON.stringify({ source, state, busy, remote, reason });
              expect(calls, label).toEqual(expected);
              expect(row?.status, label).toBe(expected.length ? "ok" : "unavailable");
              expect(row?.windows.find((w) => w.id === "seven_day")?.percentRemaining, label).toBe(
                expected.length ? 39 : undefined,
              );
            } finally {
              release?.();
            }
          }
});
