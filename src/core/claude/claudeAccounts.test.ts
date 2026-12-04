import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_SIGN_IN_ACCOUNT } from "@shared/claudeAccounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntegrationKeys } from "../integrations/secrets";
import type { SecretBroker } from "../secrets/brokers";
import {
  CLAUDE_ACCOUNT_BROKER,
  type ClaudeAccountsDeps,
  type ClaudeProbe,
  claudeAccounts,
} from "./claudeAccounts";
import {
  readSetupToken,
  registerAppSetupTokens,
  setupTokenConfigured,
  setupTokenDigest,
  setupTokenPinned,
} from "./claudeSetupToken";

const TOKEN_A = "sk-ant-oat01-AAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TOKEN_B = "sk-ant-oat01-BBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const TOKEN_C = "sk-ant-oat01-CCCCCCCCCCCCCCCCCCCCCCCCCCCC";

/** A Secrets that keeps values in memory and runs the registered broker as the real one does. */
function fakeKeys(options: { shown?: boolean; locked?: boolean } = {}) {
  const store = new Map<string, Buffer>();
  const brokers = new Map<string, SecretBroker>();
  let counter = 0;
  const keys: IntegrationKeys & { store: Map<string, Buffer>; uses: number } = {
    store,
    uses: 0,
    shown: () => options.shown !== false,
    reference: async () => `ref-${++counter}`,
    programKeys: async () => [],
    async keepHidden({ ref, value }) {
      if (options.locked) return undefined;
      const at = ref ?? `ref-${++counter}`;
      store.set(at, value);
      return at;
    },
    async forgetHidden(ref) {
      return store.delete(ref);
    },
    registerBroker(broker) {
      brokers.set(broker.id, broker);
    },
    async use(input) {
      keys.uses += 1;
      const broker = brokers.get(input.broker);
      const prepared = await broker?.prepare(input.input);
      if (!prepared) return { state: "refused" as never };
      const values: Record<string, Buffer> = {};
      for (const [name, ref] of Object.entries(prepared.facts.secrets)) {
        const value = store.get(ref);
        if (value) values[name] = value;
      }
      return { state: "completed" as never, result: await prepared.run(values) };
    },
  };
  return keys;
}

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-accounts-"));
  file = join(dir, "claude-accounts.json");
});
afterEach(() => {
  registerAppSetupTokens(undefined);
  rmSync(dir, { recursive: true, force: true });
});

function build(overrides: Partial<ClaudeAccountsDeps> = {}) {
  const keys = fakeKeys();
  const tryAgain = vi.fn();
  let standing: ReturnType<ClaudeAccountsDeps["standing"]> = { refused: false };
  let clock = 1_000;
  const probe = vi.fn(async (_token: string): Promise<ClaudeProbe> => ({ ok: true }));
  const accounts = claudeAccounts({
    file,
    keys,
    probe,
    standing: () => standing,
    tryAgain,
    signIn: () => ({}),
    now: () => clock,
    ...overrides,
  });
  return {
    accounts,
    keys,
    tryAgain,
    probe,
    setStanding: (next: typeof standing) => {
      standing = next;
    },
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const paste = (name: string, token: string) => ({ name, from: { kind: "paste", token } }) as const;

describe("claude accounts: one distinct row per account", () => {
  it("lists each saved token as its own row with its name, plan, source and expiry", async () => {
    const { accounts } = build();
    await accounts.save({ ...paste("Work", TOKEN_A), plan: "Max", expiresAt: 5_000 });
    await accounts.save(paste("Home", TOKEN_B));
    const view = await accounts.view();
    const [work, home, signIn] = view.rows;
    expect(view.rows).toHaveLength(3);
    expect(work).toMatchObject({
      name: "Work",
      plan: "Max",
      source: "setup-token",
      origin: "app",
      expiresAt: 5_000,
      pinned: true,
      inUse: true,
      measured: false,
    });
    expect(home).toMatchObject({
      name: "Home",
      source: "setup-token",
      pinned: false,
      inUse: false,
    });
    expect(signIn).toMatchObject({ id: CLAUDE_SIGN_IN_ACCOUNT, source: "sign-in", pinned: false });
    expect(new Set(view.rows.map((row) => row.id)).size).toBe(3);
  });

  it("reads a file or a program as its own source", async () => {
    const { accounts } = build({
      readFile: async () => `${TOKEN_A}\n`,
      readProgram: async () => TOKEN_B,
    });
    await accounts.save({ name: "File", from: { kind: "file", path: "/keep/token" } });
    await accounts.save({ name: "Prog", from: { kind: "program", command: ["/bin/tok"] } });
    const rows = (await accounts.view()).rows.filter((row) => row.origin === "app");
    expect(rows.map((row) => row.source)).toEqual(["file", "program"]);
  });

  it("never writes a token to its file, and keeps the file private", async () => {
    const { accounts, keys } = build();
    await accounts.save(paste("Work", TOKEN_A));
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(TOKEN_A);
    expect(text).not.toContain("sk-ant");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect([...keys.store.values()].map((value) => value.toString())).toEqual([TOKEN_A]);
  });

  it("never puts a token in a view", async () => {
    const { accounts } = build();
    const saved = await accounts.save(paste("Work", TOKEN_A));
    expect(JSON.stringify(saved)).not.toContain(TOKEN_A);
    expect(JSON.stringify(await accounts.view())).not.toContain(TOKEN_A);
  });
});

describe("claude accounts: saving tests the token first", () => {
  it("saves nothing when Claude refuses, and says the typed reason", async () => {
    const { accounts, keys } = build({
      probe: async () => ({ ok: false, kind: "refused", said: "oauth_org_not_allowed, HTTP 403" }),
    });
    const saved = await accounts.save(paste("Work", TOKEN_A));
    expect(saved).toMatchObject({
      ok: false,
      problem: "claude-refused",
      said: "oauth_org_not_allowed, HTTP 403",
    });
    expect(keys.store.size).toBe(0);
    expect((await accounts.view()).rows.filter((row) => row.origin === "app")).toEqual([]);
  });

  it("saves nothing when Claude cannot be reached", async () => {
    const { accounts } = build({ probe: async () => ({ ok: false, kind: "unreachable" }) });
    expect(await accounts.save(paste("Work", TOKEN_A))).toMatchObject({
      ok: false,
      problem: "claude-unreachable",
    });
  });

  it("refuses what is not a token, a missing name, a taken name and a missing Secrets", async () => {
    const { accounts } = build();
    expect(await accounts.save(paste("Work", "not a token"))).toMatchObject({ problem: "token" });
    expect(await accounts.save(paste("  ", TOKEN_A))).toMatchObject({ problem: "name" });
    await accounts.save(paste("Work", TOKEN_A));
    expect(await accounts.save(paste("work", TOKEN_B))).toMatchObject({ problem: "name-taken" });
    const none = build({ file: join(dir, "none.json"), keys: fakeKeys({ shown: false }) });
    expect(await none.accounts.save(paste("Work", TOKEN_A))).toMatchObject({
      problem: "no-secrets",
    });
    const locked = build({ file: join(dir, "locked.json"), keys: fakeKeys({ locked: true }) });
    expect(await locked.accounts.save(paste("Work", TOKEN_A))).toMatchObject({
      problem: "secrets-locked",
    });
  });

  it("reads a file that gives no token as a file problem and a silent program as a program problem", async () => {
    const { accounts } = build({
      readFile: async () => "nope",
      readProgram: async () => undefined,
    });
    expect(await accounts.save({ name: "F", from: { kind: "file", path: "/x" } })).toMatchObject({
      problem: "file",
    });
    expect(
      await accounts.save({ name: "P", from: { kind: "program", command: ["/x"] } }),
    ).toMatchObject({ problem: "program" });
  });
});

describe("claude accounts: pin semantics", () => {
  it("pins the first account and runs every turn on it, never on another", async () => {
    const { accounts } = build();
    await accounts.save(paste("Work", TOKEN_A));
    await accounts.save(paste("Home", TOKEN_B));
    expect(await accounts.read()).toBe(TOKEN_A);
    expect(await accounts.read()).toBe(TOKEN_A);
  });

  it("moves the pin to the account the person chooses", async () => {
    const { accounts } = build();
    await accounts.save(paste("Work", TOKEN_A));
    const home = await accounts.save(paste("Home", TOKEN_B));
    if (!home.ok) throw new Error("save failed");
    await accounts.change({ kind: "pin", id: home.id });
    expect(await accounts.read()).toBe(TOKEN_B);
    const rows = (await accounts.view()).rows;
    expect(rows.find((row) => row.id === home.id)).toMatchObject({ pinned: true, inUse: true });
  });

  it("keeps the pin when the pinned account is refused: no switch to another account", async () => {
    const { accounts, setStanding } = build();
    await accounts.save(paste("Work", TOKEN_A));
    await accounts.save(paste("Home", TOKEN_B));
    await accounts.read();
    setStanding({ refused: true, said: "oauth_org_not_allowed, HTTP 403", since: 7 });
    expect(await accounts.read()).toBe(TOKEN_A);
    const [work, home] = (await accounts.view()).rows;
    expect(work).toMatchObject({
      refused: { code: "oauth_org_not_allowed, HTTP 403", at: 7 },
      pinned: true,
    });
    expect(home?.refused).toBeUndefined();
  });

  it("says the account is pinned to the token slot, so an unreadable token is a sign-out", async () => {
    const { accounts } = build({ readFile: async () => "gone" });
    await accounts.save({ name: "F", from: { kind: "file", path: "/x" } }).catch(() => undefined);
    expect(setupTokenPinned()).toBe(false);
    const ok = build({ file: join(dir, "ok.json"), readFile: async () => TOKEN_A });
    await ok.accounts.save({ name: "F", from: { kind: "file", path: "/x" } });
    expect(setupTokenPinned()).toBe(true);
    expect(setupTokenConfigured()).toBe(true);
    expect(await readSetupToken()).toBe(TOKEN_A);
  });

  it("pins the sign-in itself, which then reads no setup token and is not pinned to one", async () => {
    const { accounts } = build();
    await accounts.save(paste("Work", TOKEN_A));
    await accounts.change({ kind: "pin", id: CLAUDE_SIGN_IN_ACCOUNT });
    expect(await accounts.read()).toBeUndefined();
    expect(setupTokenPinned()).toBe(false);
    const signIn = (await accounts.view()).rows.find((row) => row.id === CLAUDE_SIGN_IN_ACCOUNT);
    expect(signIn).toMatchObject({ pinned: true, inUse: true });
  });

  it("removes an account, forgets its token and pins the next", async () => {
    const { accounts, keys } = build();
    const work = await accounts.save(paste("Work", TOKEN_A));
    await accounts.save(paste("Home", TOKEN_B));
    if (!work.ok) throw new Error("save failed");
    await accounts.change({ kind: "remove", id: work.id });
    expect(keys.store.size).toBe(1);
    expect(await accounts.read()).toBe(TOKEN_B);
  });
});

describe("claude accounts: spread is an explicit opt-in", () => {
  it("stays pinned until the person switches spread on", async () => {
    const { accounts } = build();
    await accounts.save(paste("Work", TOKEN_A));
    await accounts.save(paste("Home", TOKEN_B));
    expect((await accounts.view()).mode).toBe("pinned");
    await accounts.change({ kind: "mode", mode: "spread" });
    expect((await accounts.view()).mode).toBe("spread");
  });

  it("skips a refused account in spread, and only then", async () => {
    const { accounts, setStanding } = build();
    await accounts.save(paste("Work", TOKEN_A));
    await accounts.save(paste("Home", TOKEN_B));
    await accounts.change({ kind: "mode", mode: "spread" });
    const first = await accounts.read();
    expect(first).toBeDefined();
    setStanding({ refused: true, said: "billing_error, HTTP 402" });
    await accounts.read();
    setStanding({ refused: false });
    const next = await accounts.read();
    expect(next).toBeDefined();
    const refused = (await accounts.view()).rows.filter((row) => row.refused);
    expect(refused.length).toBeLessThanOrEqual(1);
  });
});

describe("claude accounts: a refusal ends with the token", () => {
  it("clears the stale refused mark when the token is replaced", async () => {
    const { accounts, setStanding, tryAgain } = build();
    const saved = await accounts.save(paste("Work", TOKEN_A));
    if (!saved.ok) throw new Error("save failed");
    await accounts.read();
    setStanding({ refused: true, said: "oauth_org_not_allowed, HTTP 403", since: 9 });
    expect((await accounts.view()).rows[0]?.refused).toBeDefined();
    setStanding({ refused: false });
    const replaced = await accounts.save({ ...paste("Work", TOKEN_C), id: saved.id });
    expect(replaced.ok).toBe(true);
    expect(tryAgain).toHaveBeenCalled();
    expect((await accounts.view()).rows[0]?.refused).toBeUndefined();
    expect(await accounts.read()).toBe(TOKEN_C);
  });

  it("keeps the mark on the same token until Try again", async () => {
    const { accounts, setStanding, tryAgain } = build();
    const saved = await accounts.save(paste("Work", TOKEN_A));
    if (!saved.ok) throw new Error("save failed");
    await accounts.read();
    setStanding({ refused: true, said: "billing_error, HTTP 402", since: 3 });
    await accounts.view();
    setStanding({ refused: false });
    expect((await accounts.view()).rows[0]?.refused).toBeUndefined();
    setStanding({ refused: true, said: "billing_error, HTTP 402", since: 3 });
    expect((await accounts.view()).rows[0]?.refused).toMatchObject({
      code: "billing_error, HTTP 402",
    });
    await accounts.change({ kind: "try-again", id: saved.id });
    expect(tryAgain).toHaveBeenCalled();
  });

  it("marks an account refused when its test is refused, with the real reason", async () => {
    const { accounts, probe } = build();
    const saved = await accounts.save(paste("Work", TOKEN_A));
    if (!saved.ok) throw new Error("save failed");
    probe.mockResolvedValueOnce({
      ok: false,
      kind: "refused",
      said: "oauth_org_not_allowed, HTTP 403",
    });
    const tested = await accounts.change({ kind: "test", id: saved.id });
    expect(tested.tested).toMatchObject({ ok: false, problem: "claude-refused" });
    expect(tested.view.rows[0]?.refused?.code).toBe("oauth_org_not_allowed, HTTP 403");
    probe.mockResolvedValueOnce({ ok: true });
    const again = await accounts.change({ kind: "test", id: saved.id });
    expect(again.tested).toEqual({ ok: true });
    expect(again.view.rows[0]?.refused).toBeUndefined();
  });

  it("keeps a refusal the person's test finds on the account in use", async () => {
    const { accounts, probe } = build();
    const saved = await accounts.save(paste("Work", TOKEN_A));
    if (!saved.ok) throw new Error("save failed");
    await accounts.read();
    probe.mockResolvedValueOnce({
      ok: false,
      kind: "refused",
      said: "billing_error, HTTP 402",
    });
    const tested = await accounts.change({ kind: "test", id: saved.id });
    expect(tested.view.rows[0]?.refused?.code).toBe("billing_error, HTTP 402");
    expect((await accounts.view()).rows[0]?.refused?.code).toBe("billing_error, HTTP 402");
  });
});

describe("claude accounts: the app window reads the token with no run settings file", () => {
  it("hands the pinned account's token to the shared reader", async () => {
    const { accounts } = build();
    expect(setupTokenConfigured()).toBe(true);
    expect(await readSetupToken()).toBeUndefined();
    await accounts.save(paste("Work", TOKEN_A));
    expect(await readSetupToken()).toBe(TOKEN_A);
    expect(setupTokenDigest(TOKEN_A)).not.toContain(TOKEN_A);
  });

  it("reads a kept token from Secrets at most once in a while", async () => {
    const { accounts, keys, tick } = build();
    await accounts.save(paste("Work", TOKEN_A));
    await accounts.read();
    await accounts.read();
    await accounts.read();
    expect(keys.uses).toBe(1);
    tick(6 * 60_000);
    await accounts.read();
    expect(keys.uses).toBe(2);
  });

  it("reads no token when the broker cannot unlock Secrets", async () => {
    const { accounts } = build();
    await accounts.save(paste("Work", TOKEN_A));
    const second = build({ file, keys: fakeKeys({ shown: true }) });
    expect(await second.accounts.read()).toBeUndefined();
  });

  it("registers a broker that signs itself in, with no consent card", async () => {
    const seen: SecretBroker[] = [];
    const keys = fakeKeys();
    const register = keys.registerBroker;
    keys.registerBroker = (broker) => {
      seen.push(broker);
      register(broker);
    };
    build({ keys });
    expect(seen[0]).toMatchObject({ id: CLAUDE_ACCOUNT_BROKER, signIn: true });
    expect(seen[0]?.keeps?.consumer).toBe("claude-account");
  });
});

describe("claude accounts: a run's settings file keeps its route", () => {
  it("lists the run's tokens and changes none", async () => {
    const run = [
      {
        id: "run:a",
        name: "a",
        source: "file" as const,
        origin: "run-settings" as const,
        pinned: false,
        inUse: false,
        measured: true,
      },
    ];
    const { accounts } = build({ runSettings: async () => run });
    const view = await accounts.view();
    expect(view).toMatchObject({ runSettings: true, rows: run });
    expect(await accounts.save(paste("Work", TOKEN_A))).toMatchObject({ problem: "run-settings" });
    await accounts.change({ kind: "mode", mode: "spread" });
    expect((await accounts.view()).mode).toBe("pinned");
  });
});

describe("claude accounts: a damaged file forgets nothing", () => {
  it("lists nothing and does not overwrite a file it cannot read", async () => {
    writeFileSync(file, "{ not json");
    const { accounts } = build();
    expect((await accounts.view()).rows.filter((row) => row.origin === "app")).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });
});
