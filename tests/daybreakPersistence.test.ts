import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKeyIdentity } from "../src/core/devices/identity";
import { JOINED_HOME_FORMAT_REVISION, JoinedHome } from "../src/core/devices/joinedHome";
import { POLICY_ACCOUNT_REGISTRY, readAccountRegistry } from "../src/core/pi/accountRegistry";
import { AccountVault } from "../src/core/pi/accountVault";
import { DaybreakFailure } from "../src/core/pi/daybreakRequest";
import { daybreakSelectionOf } from "../src/core/pi/daybreakRuntime";
import { catalogRefreshesSettled } from "../src/core/pi/modelRuntime";
import { PiAccountBackend } from "../src/core/pi/piAccountBackend";
import { chatgptLoginId } from "../src/core/quota/providers/codex";
import { UnsupportedSavedDataError } from "../src/core/storage/savedDataCompatibility";
import type { DaybreakSelection } from "../src/shared/daybreak";
import { daybreakProvider } from "./helpers/daybreakProvider";
import { deferred } from "./helpers/deferred";
import { scratchDir } from "./helpers/scratchDirs";

const disk = vi.hoisted(() => ({ fail: undefined as string | undefined }));
vi.mock("../src/core/devices/identity", async (original) => {
  const real = await original<typeof import("../src/core/devices/identity")>();
  return {
    ...real,
    writePrivate: (path: string, text: string | Uint8Array) => {
      if (path === disk.fail) throw new Error("write denied");
      real.writePrivate(path, text);
    },
  };
});
const providers: Awaited<ReturnType<typeof daybreakProvider>>[] = [];
afterEach(async () => {
  disk.fail = undefined;
  vi.restoreAllMocks();
  await catalogRefreshesSettled();
  for (const provider of providers.splice(0)) await provider.close();
});
async function fixture() {
  const dir = scratchDir("daybreak-persistence-");
  const accountsDir = join(dir, "accounts");
  mkdirSync(accountsDir);
  const registryPath = join(accountsDir, "registry.json");
  writeFileSync(
    registryPath,
    JSON.stringify({
      version: 1,
      accounts: ["acct_work", "acct_personal"].map((id) => ({
        id,
        providerId: "openai-codex",
        label: id,
        kind: "subscription_oauth",
        enabled: true,
        createdAt: 1796256000000,
        login: JSON.stringify([id, null]),
      })),
      pins: {},
      oneActiveMigrated: true,
    }),
  );
  const joined = new JoinedHome(dir);
  const own = createKeyIdentity("Disposable worker");
  const grant = {
    at: "127.0.0.1:47623",
    homeKey: createKeyIdentity("Disposable home").pin,
    deviceId: "worker",
    kind: "mac" as const,
    key: own.key,
    cert: own.cert,
  };
  joined.join(grant, 1796256000000, "Home");
  const provider = await daybreakProvider();
  providers.push(provider);
  const pi = new PiAccountBackend();
  vi.spyOn(pi, "runtimeFor").mockImplementation((account) => provider.runtime(account.accountId));
  const options = {
    pi,
    beforeDaybreakEnable: () => {
      if (!joined.protectAccountPolicies()) throw new DaybreakFailure("unsupported-route");
    },
  };
  const vault = AccountVault.create({ accountsDir }, options);
  return { dir, accountsDir, registryPath, joined, grant, vault, options, pi, provider };
}

// The accepted policy requires its compatibility boundary first, and failed saves must leave the choice unchanged.
describe("Daybreak account persistence and worker boundary", () => {
  it("keeps one account's choice across reopen, off and re-enable without lowering the grant", async () => {
    const { accountsDir, vault, options, joined } = await fixture();
    expect(joined.read()?.version).toBe(1);
    await vault.setDaybreakBlue("acct_work", true);
    expect(joined.read()?.version).toBe(JOINED_HOME_FORMAT_REVISION);
    const reopened = AccountVault.create({ accountsDir }, options);
    expect(reopened.get("acct_work")?.daybreakBlue).toBe(true);
    expect(reopened.get("acct_personal")?.daybreakBlue).toBeUndefined();
    await reopened.setDaybreakBlue("acct_work", false);
    expect(joined.read()?.version).toBe(JOINED_HOME_FORMAT_REVISION);
    expect(
      AccountVault.create({ accountsDir }, options).get("acct_work")?.daybreakBlue,
    ).toBeUndefined();
    await reopened.setDaybreakBlue("acct_work", true);
    expect(AccountVault.create({ accountsDir }, options).get("acct_work")?.daybreakBlue).toBe(true);
  });

  it.each(["home.json", `accounts/${POLICY_ACCOUNT_REGISTRY}`])(
    "does not enable in memory or on disk when %s cannot be written",
    async (file) => {
      const { dir, accountsDir, registryPath, vault, options, joined } = await fixture();
      const before = readFileSync(registryPath, "utf8");
      disk.fail = join(dir, file);
      await expect(vault.setDaybreakBlue("acct_work", true)).rejects.toThrow("write denied");
      expect(vault.get("acct_work")?.daybreakBlue).toBeUndefined();
      const kept = existsSync(registryPath)
        ? registryPath
        : join(accountsDir, POLICY_ACCOUNT_REGISTRY);
      expect(readFileSync(kept, "utf8")).toBe(before);
      expect(
        AccountVault.create({ accountsDir }, options).get("acct_work")?.daybreakBlue,
      ).toBeUndefined();
      expect(joined.read()?.version).toBe(file === "home.json" ? 1 : JOINED_HOME_FORMAT_REVISION);
    },
  );

  it("preserves the boundary through grant, address and name replacement and refuses an unknown future grant", async () => {
    const { dir, vault, joined, grant } = await fixture();
    await vault.setDaybreakBlue("acct_work", true);
    joined.name("New home name");
    joined.routes("127.0.0.1:47624", []);
    joined.join(grant, 1796256001000, "Rejoined home");
    expect(joined.read()).toMatchObject({
      version: JOINED_HOME_FORMAT_REVISION,
      name: "Rejoined home",
      grant,
    });
    const path = join(dir, "home.json");
    const future = JSON.stringify({ ...joined.read(), version: JOINED_HOME_FORMAT_REVISION + 1 });
    writeFileSync(path, future);
    expect(joined.savedByNewer()).toBe(true);
    expect(() => joined.join(grant, 1796256002000)).toThrow();
    expect(readFileSync(path, "utf8")).toBe(future);
  });

  it("moves the complete registry without moving stores and restores the grant boundary before reopening", async () => {
    const { dir, accountsDir, registryPath, vault, options, joined, grant } = await fixture();
    const store = join(accountsDir, "openai-codex", "acct_work");
    mkdirSync(store, { recursive: true });
    const marker = join(store, "fixture.txt");
    writeFileSync(marker, "harness-owned store");
    await vault.setDaybreakBlue("acct_work", true);
    expect(existsSync(registryPath)).toBe(false);
    const canonical = join(accountsDir, POLICY_ACCOUNT_REGISTRY);
    const bytes = readFileSync(canonical, "utf8");
    expect(JSON.parse(bytes).accounts.map((row: { id: string }) => row.id)).toEqual([
      "acct_work",
      "acct_personal",
    ]);
    expect(readFileSync(marker, "utf8")).toBe("harness-owned store");
    joined.leave({ name: "Home", reason: "left", at: 1796256001000 });
    joined.join(grant, 1796256002000);
    expect(joined.read()?.version).toBe(1);
    expect(AccountVault.create({ accountsDir }, options).get("acct_work")?.daybreakBlue).toBe(true);
    expect(joined.read()?.version).toBe(JOINED_HOME_FORMAT_REVISION);
    expect(readFileSync(canonical, "utf8")).toBe(bytes);
    expect(existsSync(join(dir, "accounts", "registry.json"))).toBe(false);
  });

  it("refuses conflicting legacy state without merging, discarding or rewriting either registry", async () => {
    const { accountsDir, registryPath, vault, options } = await fixture();
    await vault.setDaybreakBlue("acct_work", true);
    const canonical = join(accountsDir, POLICY_ACCOUNT_REGISTRY);
    const before = readFileSync(canonical, "utf8");
    const legacy = JSON.stringify({ version: 1, accounts: [], pins: {} });
    writeFileSync(registryPath, legacy);
    expect(() => AccountVault.create({ accountsDir }, options)).toThrow(UnsupportedSavedDataError);
    expect(readFileSync(canonical, "utf8")).toBe(before);
    expect(readFileSync(registryPath, "utf8")).toBe(legacy);
  });

  it.each(["future", "malformed-policy"])(
    "refuses %s before warming or modifying the registry",
    async (kind) => {
      const { accountsDir, registryPath, options, pi } = await fixture();
      const raw = JSON.parse(readFileSync(registryPath, "utf8"));
      if (kind === "future") raw.version = 999;
      else raw.accounts[0].daybreakBlue = "true";
      const bytes = JSON.stringify(raw);
      writeFileSync(registryPath, bytes);
      expect(() => readAccountRegistry(accountsDir)).toThrow(UnsupportedSavedDataError);
      expect(() => AccountVault.create({ accountsDir }, options)).toThrow(
        UnsupportedSavedDataError,
      );
      expect(pi.runtimeFor).not.toHaveBeenCalled();
      expect(readFileSync(registryPath, "utf8")).toBe(bytes);
    },
  );

  it.each([
    { change: "changed-login", stage: "prepared" },
    { change: "removed", stage: "prepared" },
    { change: "changed-login", stage: "sent" },
    { change: "removed", stage: "sent" },
  ] as const)(
    "keeps the $stage request separate after its account is $change",
    async ({ change, stage }) => {
      const { vault, provider, pi } = await fixture();
      await vault.setDaybreakBlue("acct_work", true);
      const runtime = await vault.runtimeFor("acct_work");
      const model = runtime.getModel("openai-codex", "gpt-6.2-sol");
      if (!model) throw new Error("The pinned Pi catalog must contain the requested model.");
      const observations: DaybreakSelection[] = [];
      const unsubscribe = vault.onDaybreak((selection) => observations.push(selection));
      const started = deferred<void>();
      const gate = deferred<void>();
      const completion = runtime.completeSimple(
        model,
        { messages: [{ role: "user", content: "Reply with OK.", timestamp: 1796256000000 }] },
        {
          transport: "sse",
          onPayload: async () => {
            if (stage === "prepared") {
              started.resolve();
              await gate.promise;
            }
          },
          onProviderStreamEvent: async (event) => {
            if (
              stage === "sent" &&
              event &&
              typeof event === "object" &&
              "type" in event &&
              event.type === "response.created"
            ) {
              started.resolve();
              await gate.promise;
            }
          },
        },
      );
      try {
        await started.promise;
        expect(observations.map((selection) => selection.phase)).toEqual(
          stage === "sent" ? ["requested", "sent"] : ["requested"],
        );
        if (change === "removed") await vault.remove("acct_work");
        else {
          const replacement = await provider.runtime("replacement-login");
          const auth = await replacement.getAuth(model);
          const login = chatgptLoginId(auth?.auth.apiKey ?? "");
          if (!login)
            throw new Error("The disposable replacement login must identify its account.");
          vi.spyOn(pi, "runtimeFor").mockImplementation((account) =>
            account.accountId === "acct_work"
              ? Promise.resolve(replacement)
              : provider.runtime(account.accountId),
          );
          vault.noteCredentialRead("acct_work", { login });
          expect(vault.get("acct_work")?.daybreakBlue).toBeUndefined();
        }
      } finally {
        gate.resolve();
        await completion;
        unsubscribe();
      }
      const reply = await completion;
      expect(daybreakSelectionOf(reply)).toMatchObject({
        accountId: "acct_work",
        phase: stage === "sent" ? "confirmed" : "failed",
        sent: stage === "sent",
      });
      expect(provider.requests).toHaveLength(stage === "sent" ? 1 : 0);
      expect(observations.map((selection) => selection.phase)).toEqual(
        stage === "sent" ? ["requested", "sent"] : ["requested"],
      );
      const current = (await vault.views()).find((account) => account.id === "acct_work");
      if (change === "removed") expect(current).toBeUndefined();
      else expect(current?.daybreak).toMatchObject({ enabled: false });
      expect(current?.daybreak?.last).toBeUndefined();
    },
  );

  // The bounded request-order check reaches Prepare, Toggle, Send in either direction.
  // Holding the real adapter's payload hook exposes that boundary without a timed sleep.
  it.each([
    { initial: false, next: true, before: undefined, after: { cyber: "daybreak_blue" } },
    { initial: true, next: false, before: { cyber: "daybreak_blue" }, after: undefined },
  ])("sends the prepared $initial choice after a toggle to $next", async (choice) => {
    const { vault, provider } = await fixture();
    if (choice.initial) await vault.setDaybreakBlue("acct_work", true);
    const runtime = await vault.runtimeFor("acct_work");
    const model = runtime.getModel("openai-codex", "gpt-6.2-sol");
    if (!model) throw new Error("The pinned Pi catalog must contain the requested model.");
    const context = {
      messages: [{ role: "user" as const, content: "Reply with OK.", timestamp: 1796256000000 }],
    };
    const prepared = deferred<void>();
    const gate = deferred<void>();
    const completion = runtime.completeSimple(model, context, {
      transport: "sse",
      onPayload: async () => {
        prepared.resolve();
        await gate.promise;
      },
    });
    try {
      await prepared.promise;
      expect(provider.requests).toHaveLength(0);
      await vault.setDaybreakBlue("acct_work", choice.next);
    } finally {
      gate.resolve();
      await completion;
    }
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]?.body.access_programs).toEqual(choice.before);
    expect((await completion).stopReason).toBe("stop");
    const next = await runtime.completeSimple(model, context, { transport: "sse" });
    expect(next.stopReason).toBe("stop");
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1]?.body.access_programs).toEqual(choice.after);
  });

  it("prepares its own enabled account and reaches a confirmed completion", async () => {
    const { vault, provider } = await fixture();
    await vault.setDaybreakBlue("acct_work", true);
    const runtime = await vault.runtimeFor("acct_work");
    const model = runtime.getModel("openai-codex", "gpt-6.2-sol");
    if (!model) throw new Error("The pinned Pi catalog must contain the requested model.");
    const reply = await runtime.completeSimple(
      model,
      { messages: [{ role: "user", content: "Reply with OK.", timestamp: 1796256000000 }] },
      { transport: "sse" },
    );
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({
      account: "acct_work",
      body: { access_programs: { cyber: "daybreak_blue" } },
    });
    expect(daybreakSelectionOf(reply)).toMatchObject({
      accountId: "acct_work",
      requested: true,
      sent: true,
      reported: "daybreak_blue",
      phase: "confirmed",
    });
    expect(vault.get("acct_personal")?.daybreakBlue).toBeUndefined();
  });

  it("does not let an earlier enable overtake a later off while credential resolution waits", async () => {
    const { vault, pi, registryPath } = await fixture();
    const original = vi.mocked(pi.runtimeFor).getMockImplementation();
    if (!original) throw new Error("The isolated runtime factory is required.");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(pi, "runtimeFor").mockImplementation(async (account) => {
      await gate;
      return original(account);
    });
    const enabling = vault.setDaybreakBlue("acct_work", true);
    const rejected = expect(enabling).rejects.toBeInstanceOf(DaybreakFailure);
    await vault.setDaybreakBlue("acct_work", false);
    release();
    await rejected;
    expect(vault.get("acct_work")?.daybreakBlue).toBeUndefined();
    expect(JSON.parse(readFileSync(registryPath, "utf8")).accounts[0].daybreakBlue).toBeUndefined();
  });
});
