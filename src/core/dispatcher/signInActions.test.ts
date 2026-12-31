import type { AccountView } from "@shared/accounts";
import type { CustomApiView } from "@shared/customApi";
import type { DeviceView } from "@shared/devices";
import type { ForgesView } from "@shared/forges";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { UNMANAGED } from "@shared/managedPolicy";
import type { ComputerSignIns, DeviceSignInEvent } from "@shared/signIns";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  CLAUDE_MODEL,
  CODEX_MODEL,
  claudeLogin,
  type FlagshipAccount,
  runtimeKind,
  setupWithFlagship,
} from "../../../tests/helpers/firstmateFlagship";
import { fakeClockEachTest, tick } from "../../../tests/helpers/firstmateHarness";
import { grok } from "../../../tests/helpers/levelPool";
import { computerPortOf } from "../computers/computers";
import type { CoreServices } from "../coreServices";
import { DeviceSignIns } from "../devices/deviceSignIns";
import { createCoreDispatcher } from "../dispatcher";
import { SignInHost } from "../helper/signIns";
import { CardStore } from "../storage/cardStore";
import { FIRSTMATE_RECIPIENT, INBOX_GRACE_MS } from "../storage/inboxStore";
import { accountHandlers } from "./accountHandlers";
import { signInActionHandlers } from "./signInActions";

const MINI: DeviceView = { id: "mini", kind: "work", name: "Mac mini", pairedAt: 1 };

const MINI_ACCOUNT: AccountView = {
  id: "acct-mini-1",
  providerId: "openai-codex",
  kind: "subscription_oauth",
  label: "Work Codex",
  enabled: true,
  pinned: false,
  connected: true,
  createdAt: 1,
};

const MINI_SIGN_INS: ComputerSignIns = {
  providers: [],
  accounts: [MINI_ACCOUNT],
  quota: null,
  forges: {
    signIns: [
      {
        host: "github.com",
        name: "GitHub",
        login: "octocat",
        state: "ok",
        since: 1,
      },
    ],
    hosts: [{ host: "github.com", name: "GitHub" }],
    servers: [{ kind: "gitlab", name: "GitLab", browser: true }],
    githubCli: true,
  },
  custom: [],
  served: [],
};

const CUSTOM_VIEW: CustomApiView = {
  accountId: "custom-1",
  label: "Acme",
  baseUrl: "https://api.acme.example/v1",
  mode: "public",
  protocol: "openai-completions",
  keyPresent: true,
  noKey: false,
  headers: [],
  enabled: true,
  allowStorageDefault: false,
  certificates: [],
  models: [],
};

const HOME_FORGES: ForgesView = {
  signIns: [],
  hosts: [{ host: "github.com", name: "GitHub" }],
  servers: [],
  flow: null,
  ended: null,
  githubCli: false,
};

function makeDeviceSignIns(changes: string[], inReach = true, reportsVersion = true) {
  const asked: Array<{ deviceId: string; channel: string; args: unknown[] }> = [];
  const events: DeviceSignInEvent[] = [];
  const signIns = new DeviceSignIns({
    devices: () => [MINI],
    work: {
      ask: async (deviceId, channel, args) => {
        asked.push({ deviceId, channel, args: args as unknown[] });
        if (channel === "inf:sign-ins:list") return MINI_SIGN_INS;
        if (channel === "inf:sign-ins:forge-cli") return { ok: true, host: "github.com" };
        if (channel === "inf:sign-ins:forge-key") return { ok: true, host: "gitlab.com" };
        if (channel === "inf:sign-ins:custom-profiles") return [];
        if (channel === "inf:sign-ins:custom-address")
          return { destination: "https://api.acme.example/v1", network: "public" };
        if (channel === "inf:sign-ins:custom-review")
          return { destination: "https://api.acme.example/v1", certificates: [] };
        if (channel === "inf:sign-ins:custom-connect") return { view: CUSTOM_VIEW, listed: [] };
        if (channel === "inf:sign-ins:custom-check") return CUSTOM_VIEW;
        if (channel === "inf:sign-ins:custom-discover") return [];
        if (channel === "inf:sign-ins:custom-cancel") return { ok: true };
        if (channel === "inf:sign-ins:custom-save") return CUSTOM_VIEW;
        if (channel === "inf:sign-ins:custom-recheck") return CUSTOM_VIEW;
        return { ok: true };
      },
      onWorkDevice: () => () => {},
      inReach: () => inReach,
      // Like the home's own reading, a computer with no connection up reports no version.
      version: () =>
        reportsVersion ? { contract: PROTOCOL_VERSION, takesWork: true, changes } : undefined,
    },
    emit: (channel, payload) => {
      if (channel === "inf:devices:sign-in") events.push(payload as DeviceSignInEvent);
    },
    broadcastEvent: () => {},
  });
  return { signIns, asked, events };
}

function makeServices(
  deviceSignIns: DeviceSignIns,
  homeAccounts: FlagshipAccount[] = [MINI_ACCOUNT],
  world?: ReturnType<typeof setupWithFlagship>,
) {
  const homeCalls: string[] = [];
  const vault = {
    customProfiles: () => {
      homeCalls.push("home:custom:profiles");
      return [];
    },
    customReview: () => {
      homeCalls.push("home:custom:review");
      return { destination: "https://home.example/v1", certificates: [] };
    },
    customAddress: () => {
      homeCalls.push("home:custom:address");
      return { destination: "https://home.example/v1", network: "public" };
    },
    customConnect: () => {
      homeCalls.push("home:custom:connect");
      return { view: CUSTOM_VIEW, listed: [] };
    },
    customCheck: () => {
      homeCalls.push("home:custom:check");
      return CUSTOM_VIEW;
    },
    customDiscover: () => {
      homeCalls.push("home:custom:discover");
      return [];
    },
    customCancel: () => {
      homeCalls.push("home:custom:cancel");
    },
    customReplacement: () => null,
    customSave: async () => {
      homeCalls.push("home:custom:save");
      return { id: CUSTOM_VIEW.accountId };
    },
    customViews: () => [CUSTOM_VIEW],
    customRecheck: async () => {
      homeCalls.push("home:custom:recheck");
      return CUSTOM_VIEW;
    },
    get: (id: string) => homeAccounts.find((a) => a.id === id),
    remove: async (id: string) => {
      const index = homeAccounts.findIndex((a) => a.id === id);
      if (index >= 0) homeAccounts.splice(index, 1);
    },
    add: async () => {
      if (!homeAccounts.some((a) => a.id === MINI_ACCOUNT.id)) homeAccounts.push(MINI_ACCOUNT);
      homeCalls.push("home:accounts:add");
      return { id: MINI_ACCOUNT.id };
    },
    signIn: async () => {
      homeCalls.push("home:accounts:sign-in");
    },
    views: async () => homeAccounts,
  };
  const forges = {
    view: () => HOME_FORGES,
    signIn: () => {
      homeCalls.push("home:forges:sign-in");
      return {
        host: "github.com",
        userCode: "ABCD",
        verificationUri: "https://github.com/login/device",
        expiresAt: 1,
      };
    },
    signInWithBrowser: () => {
      homeCalls.push("home:forges:sign-in-browser");
      return {
        host: "gitlab.com",
        userCode: "EFGH",
        verificationUri: "https://gitlab.com/oauth",
        expiresAt: 1,
      };
    },
    signInWithKey: async () => {
      homeCalls.push("home:forges:sign-in-key");
      return { ok: true as const, host: "gitlab.com" };
    },
    signInWithCli: async () => {
      homeCalls.push("home:forges:sign-in-cli");
      return { ok: true as const, host: "github.com" };
    },
    cancel: () => {
      homeCalls.push("home:forges:cancel");
    },
    setCommitIdentity: () => {
      homeCalls.push("home:forges:commit-identity");
    },
    signOut: () => {
      homeCalls.push("home:forges:sign-out");
    },
  };
  const services = {
    deviceSignIns,
    vault,
    forges,
    slots: { reconcile: () => {} },
    firstRun: { reconcile: () => {} },
    servedModels: { refresh: async () => {} },
    claudeSignInEnded: () => {},
    moveBeforeDisconnect: async () => undefined,
    redeemSavedReset: async () => ({ status: "redeemed" }),
    setUseSavedResets: async () => {},
    supervisor: { sessions: { accountHasActiveTurns: () => false } },
    firstmate: { boundAccount: () => null, isBusy: () => false },
    settings: { getFirstmateAccount: () => null },
    computerPort: computerPortOf(
      {
        providers: () => [],
        forges,
        vault: vault as never,
        homeQuota: {
          quota: { latest: () => undefined },
          setKeepGoingOnCredits: () => {},
          setAllowanceReader: async () => {},
          checkReader: async () => ({ ok: true, windows: [] }),
          refusedForLimit: () => [],
        },
        upkeep: {
          served: {
            forget: () => {},
            refresh: () => {},
            read: () => undefined,
            reads: () => false,
            speeds: () => undefined,
            speedExpiresAt: () => undefined,
            persistentUntil: () => undefined,
            servedSpeed: () => undefined,
            noteServedSpeed: () => {},
          },
          settings: world?.settings ?? {
            getRoutingSettings: () => ({ pins: [] }) as never,
            setRoutingSettings: () => {},
            getFirstmateAccount: () => null,
            setFirstmateAccount: () => {},
          },
          slots: { forgetProvider: () => {}, reconcile: () => {} },
          firstmate: world?.agent ?? {
            onAccountSignedIn: () => {},
            disconnectAccount: async () => {},
            boundAccount: () => null,
            isBusy: () => false,
          },
          sessions: { disconnectAccount: async () => {}, accountHasActiveTurns: () => false },
          emit: () => {},
        },
        firstRun: () => ({ reconcile: () => {} }),
        // AccountStore.checkAccount's own cases are accountStore.test.ts's; no case here presses it.
        checkModels: async () => ({ outcome: "none" }),
        now: () => 1,
        copies: {} as never,
        folders: {} as never,
        policy: { current: () => UNMANAGED },
      },
      {
        signIns: deviceSignIns,
        policies: { of: () => null },
        reachOf: () => "in-reach",
        versions: { version: () => undefined },
        copies: { copiesOn: () => ({}) as never },
        orders: { ask: async () => ({}) },
      },
    ),
    broadcastEvent: () => {},
  } as unknown as CoreServices;
  return { services, homeCalls };
}

describe("first mate recovery after switching providers", () => {
  fakeClockEachTest();
  const limited = { ...MINI_ACCOUNT, id: "limited", useOn: ["project"] };
  const authError = "401 Unauthorized: invalid token";

  async function switched(account?: AccountView, model = CODEX_MODEL, available = true) {
    const t = setupWithFlagship({
      accounts: [claudeLogin(), limited, ...(account ? [account] : [])],
      availableModels: [CLAUDE_MODEL, model],
      providerViews: () => [{ id: model.provider, authTypes: available ? ["oauth"] : [] }],
      claudeSeat: true,
      seatsNameTheirModel: true,
    });
    t.settings.setFirstmateModel(CLAUDE_MODEL);
    await t.agent.converse("hello");
    t.sessions[0]?.emitTurnEnd("Hi");
    t.sessions[0]?.resolveNextPrompt();
    await tick();
    await t.agent.applyModelSetting(model);
    await tick();
    const session = t.sessions[1];
    if (!session) throw new Error(`The model switch did not open ${model.provider}`);
    const { signIns } = makeDeviceSignIns([]);
    onTestFinished(() => signIns.dispose());
    const { services } = makeServices(signIns, t.accounts, t);
    const handlers = signInActionHandlers(services, {
      stoppable: (run) =>
        run({
          prompt: async () => "",
          notify: () => {},
          openExternal: async () => {},
          signal: new AbortController().signal,
        }),
      reapplyCustomFile: () => {},
    });
    return {
      ...t,
      session,
      services,
      handlers,
      rows: () => t.inbox.allFor(FIRSTMATE_RECIPIENT),
      authCard: () => t.cards().find((card) => card.id === "card-fm-auth"),
    };
  }

  it.each(["idle", "busy"])(
    "does not restore detached Codex when Claude cannot bind: %s",
    async (when) => {
      const t = setupWithFlagship({
        accounts: [MINI_ACCOUNT, { ...claudeLogin(), useOn: ["project"] }],
        availableModels: [CODEX_MODEL, CLAUDE_MODEL],
        providerViews: () => [{ id: CLAUDE_MODEL.provider, authTypes: ["oauth"] }],
        claudeSeat: true,
        seatsNameTheirModel: true,
      });
      t.settings.setFirstmateModel(CODEX_MODEL);
      await t.agent.converse("What changed?");
      expect(runtimeKind(t.specs[0])).toBe(`runtime-${MINI_ACCOUNT.id}`);
      if (when === "busy") await t.agent.applyModelSetting(CLAUDE_MODEL);
      t.sessions[0]?.emitTurnEnd("The build passed.");
      t.sessions[0]?.resolveNextPrompt();
      await tick();
      if (when === "idle") await t.agent.applyModelSetting(CLAUDE_MODEL);
      else await t.agent.converse("Which changes need review?");
      await tick();
      const card = t.cards().find((entry) => entry.id === "card-fm-auth");
      expect(card?.body).toContain("Claude");
      expect(card?.actions.map((action) => action.effect)).toEqual([
        { kind: "open", target: "subscriptions", addAccount: CLAUDE_MODEL.provider },
        { kind: "open", target: "subscriptions" },
      ]);
    },
  );

  it.each([CODEX_MODEL, grok])(
    "offers direct sign-in to $provider and keeps settings without a bound account",
    async (model) => {
      const t = await switched(undefined, model);
      await t.agent.converse("What needs my attention?");
      t.session.emitTurnFailed(authError);
      t.session.resolveNextPrompt();
      await tick();
      expect(t.authCard()?.actions).toMatchObject([
        {
          id: "sign-in",
          default: true,
          effect: { kind: "open", target: "subscriptions", addAccount: model.provider },
        },
        {
          id: "open-settings",
          variant: "secondary",
          effect: { kind: "open", target: "subscriptions" },
        },
      ]);
      expect(t.authCard()?.actions[1]?.effect).not.toHaveProperty("addAccount");
    },
  );

  it("keeps only settings when the selected provider has no sign-in method", async () => {
    const t = await switched(undefined, CODEX_MODEL, false);
    await t.agent.converse("Show my open pull requests");
    t.session.emitTurnFailed(authError);
    t.session.resolveNextPrompt();
    await tick();
    expect(t.authCard()?.actions.map((action) => action.effect)).toEqual([
      { kind: "open", target: "subscriptions" },
    ]);
  });

  it.each(["sign-in", "add", "replace", "overlap"] as const)(
    "delivers once on the matching account before the original deadline: %s",
    async (action) => {
      const previous = action === "replace" ? { ...MINI_ACCOUNT, id: "removed" } : MINI_ACCOUNT;
      const t = await switched(action === "add" ? undefined : previous);
      await t.agent.converse("Show my open pull requests");
      t.session.emitTurnFailed(authError);
      const signIn = () => t.handlers["inf:accounts:sign-in"](MINI_ACCOUNT.id);
      if (action === "overlap") {
        await signIn();
        await tick();
        expect(t.session.dispose).not.toHaveBeenCalled();
        expect(t.sessions).toHaveLength(2);
      }
      t.session.resolveNextPrompt();
      await tick();
      const deadline = Date.now() + INBOX_GRACE_MS;
      if (action !== "overlap") {
        const held = t.rows()[0];
        expect(held?.failures).toBe(1);
        if (!held?.nextAttemptAt) throw new Error("Expected a delayed retry");
        if (action === "sign-in") {
          expect(t.authCard()?.actions[0]?.effect).toEqual({
            kind: "host",
            op: "restore-account",
            arg: previous.id,
          });
          const cancelled = signInActionHandlers(t.services, {
            stoppable: async () => {
              throw new Error("Cancelled");
            },
            reapplyCustomFile: () => {},
          });
          await expect(cancelled["inf:accounts:sign-in"](previous.id)).rejects.toThrow("Cancelled");
        }
        if (action === "replace") {
          expect(t.settings.getFirstmateAccount()).toBe(previous.id);
          await accountHandlers(t.services)["inf:accounts:remove"](previous.id);
          expect(t.settings.getFirstmateAccount()).toBeNull();
          expect(t.accounts.some((a) => a.id === previous.id)).toBe(false);
        }
        await t.handlers["inf:accounts:sign-in"](limited.id);
        await tick();
        expect(t.sessions).toHaveLength(2);
        expect(t.rows()[0]?.nextAttemptAt).toBe(held.nextAttemptAt);
        if (action === "sign-in") await signIn();
        else await t.handlers["inf:accounts:add"](CODEX_MODEL.provider, "oauth");
        await tick();
        expect(Date.now()).toBeLessThan(held.nextAttemptAt);
      }
      const retry = t.sessions[2];
      expect(runtimeKind(t.specs[2])).toBe(`runtime-${MINI_ACCOUNT.id}`);
      expect(retry?.prompts).toHaveLength(1);
      expect(retry?.prompts[0]).toContain("Show my open pull requests");
      retry?.emitTurnEnd("Done");
      retry?.resolveNextPrompt();
      await tick();
      expect(t.rows()).toHaveLength(0);
      expect(t.authCard()).toBeUndefined();
      vi.setSystemTime(deadline);
      t.agent.pokeInbox();
      await tick();
      expect(t.sessions).toHaveLength(3);
      expect(retry?.prompts).toHaveLength(1);
    },
  );

  it.each(["Auto", "pinned"])(
    "retries only on the next binding with %s selected",
    async (choice) => {
      const t = await switched(MINI_ACCOUNT);
      const sibling = { ...MINI_ACCOUNT, id: "personal", label: "Personal Codex" };
      t.accounts.push(sibling);
      t.setHeadroom(MINI_ACCOUNT.id, 10);
      t.setHeadroom(sibling.id, 90);
      await t.agent.converse("Summarize my open reviews");
      t.session.emitTurnFailed(authError);
      t.session.resolveNextPrompt();
      await tick();
      if (choice === "Auto") {
        t.settings.setFirstmateAccount(null);
        await t.agent.applyAccountSetting(MINI_ACCOUNT.id);
      }
      const waiting = t.rows();
      const expected = choice === "Auto" ? sibling : MINI_ACCOUNT;
      const other = choice === "Auto" ? MINI_ACCOUNT : sibling;
      await t.handlers["inf:accounts:sign-in"](other.id);
      await tick();
      expect(t.sessions).toHaveLength(2);
      expect(t.rows()).toEqual(waiting);
      expect(t.settings.getFirstmateAccount()).toBe(choice === "Auto" ? null : MINI_ACCOUNT.id);
      await t.handlers["inf:accounts:sign-in"](expected.id);
      await tick();
      expect(runtimeKind(t.specs[2])).toBe(`runtime-${expected.id}`);
      expect(t.sessions[2]?.prompts).toHaveLength(1);
      expect(t.sessions[2]?.prompts[0]).toContain("Summarize my open reviews");
    },
  );

  it.each(["add", "replace"])(
    "updates the open sign-in card after a failed retry: %s",
    async (action) => {
      const previous = { ...MINI_ACCOUNT, id: "removed" };
      const t = await switched(action === "replace" ? previous : undefined);
      await t.agent.converse("Review the latest build");
      t.session.emitTurnFailed(authError);
      t.session.resolveNextPrompt();
      await tick();
      const original = t.authCard();
      if (!original) throw new Error("Expected a sign-in card");
      if (action === "replace")
        await accountHandlers(t.services)["inf:accounts:remove"](previous.id);
      await t.handlers["inf:accounts:add"](CODEX_MODEL.provider, "oauth");
      await tick();
      const retry = t.sessions[2];
      if (!retry) throw new Error("Expected a retry on the new account");
      retry.emitTurnFailed(authError);
      retry.resolveNextPrompt();
      await tick();
      expect(t.cards().filter((card) => card.id === original.id)).toHaveLength(1);
      expect(t.authCard()?.createdAt).toBe(original.createdAt);
      expect(t.authCard()?.actions[0]?.effect).toEqual({
        kind: "host",
        op: "restore-account",
        arg: MINI_ACCOUNT.id,
      });
      expect(new CardStore(t.db).history(original.id)).toMatchObject([
        { actions: original.actions },
      ]);
    },
  );

  it("keeps an unrelated provider outage on its own timer", async () => {
    const t = await switched(MINI_ACCOUNT);
    await t.agent.converse("Review my changes");
    t.session.emitTurnFailed("Connection error.");
    t.session.resolveNextPrompt();
    await tick();
    const held = t.rows();
    expect(held[0]?.failures).toBe(1);
    await t.handlers["inf:accounts:sign-in"](MINI_ACCOUNT.id);
    await tick();
    expect(t.sessions).toHaveLength(2);
    expect(t.rows()).toEqual(held);
  });

  it("releases a thrown auth preflight without advancing a different failed row", async () => {
    const t = await switched(MINI_ACCOUNT);
    await t.agent.converse("Check the build");
    t.session.emitTurnFailed("Connection error.");
    t.session.resolveNextPrompt();
    await tick();
    const held = t.rows().find((row) => row.origin === "captain");
    expect(held?.failures).toBe(1);
    const id = t.inbox.enqueue(
      FIRSTMATE_RECIPIENT,
      "What is waiting for review?",
      undefined,
      "captain",
    );
    t.agent.pokeInbox();
    await tick();
    t.session.rejectNextPrompt("No API key found for openai-codex.\n\nUse /login to log in.");
    await tick();
    expect(t.rows().find((row) => row.id === id)).toMatchObject({
      attempts: 1,
      failures: 0,
      deliveredAt: null,
    });
    await t.handlers["inf:accounts:sign-in"](MINI_ACCOUNT.id);
    await tick();
    expect(t.rows().find((row) => row.id === held?.id)).toEqual(held);
    expect(t.sessions[2]?.prompts).toHaveLength(1);
    expect(t.sessions[2]?.prompts[0]).toContain("What is waiting for review?");
    expect(t.inbox.get(id)?.deliveredAt).toEqual(expect.any(Number));
  });
});

describe("unified sign-in channels", () => {
  it("routes inf:accounts:*, inf:forges:* and custom actions to the home or target computer", async () => {
    const { signIns, asked } = makeDeviceSignIns([
      "computer-forge-servers",
      "computer-sign-in-enterprise-host",
      "forge-commit-identity",
    ]);
    await signIns.refresh("mini");
    asked.length = 0;

    const { services, homeCalls } = makeServices(signIns);
    const handlers = signInActionHandlers(services, {
      stoppable: (run) =>
        run({
          prompt: async () => "",
          notify: () => {},
          openExternal: async () => {},
          signal: new AbortController().signal,
        }),
      reapplyCustomFile: () => {},
    });

    try {
      // Home path (no deviceId)
      await handlers["inf:accounts:custom:profiles"]();
      await handlers["inf:accounts:custom:address"]("https://home.example/v1");
      await handlers["inf:accounts:custom:review"]("https://home.example/v1", "public");
      await handlers["inf:accounts:custom:cancel"]("d1");
      await handlers["inf:forges:sign-in"]("github.com");
      await handlers["inf:forges:cancel"]();
      await handlers["inf:forges:commit-identity"]("github.com", null, "a".repeat(64));
      expect(homeCalls).toEqual([
        "home:custom:profiles",
        "home:custom:address",
        "home:custom:review",
        "home:custom:cancel",
        "home:forges:sign-in",
        "home:forges:cancel",
        "home:forges:commit-identity",
      ]);
      homeCalls.length = 0;

      // Work computer path (deviceId supplied)
      await handlers["inf:accounts:custom:profiles"]("mini");
      await handlers["inf:accounts:custom:address"]("https://api.acme.example/v1", "mini");
      await handlers["inf:accounts:custom:review"](
        "https://api.acme.example/v1",
        "public",
        null,
        "mini",
      );
      await handlers["inf:accounts:custom:check"]("d1", "m1", "mini");
      await handlers["inf:accounts:custom:discover"]("d1", "mini");
      await handlers["inf:accounts:custom:cancel"]("d1", "mini");
      await handlers["inf:accounts:custom:save"]("d1", false, "mini");
      await handlers["inf:accounts:custom:recheck"]("custom-1", "mini");

      const added = await handlers["inf:accounts:add"]("openai-codex", "oauth", {
        deviceId: "mini",
      });
      expect("signInId" in added).toBe(true);

      const reauthed = await handlers["inf:accounts:sign-in"]("acct-mini-1", { deviceId: "mini" });
      expect("signInId" in reauthed).toBe(true);

      const forgeStarted = await handlers["inf:forges:sign-in"]("github.com", "mini");
      expect("signInId" in forgeStarted).toBe(true);

      const forgeBrowser = await handlers["inf:forges:sign-in-browser"](
        { kind: "gitlab", address: "gitlab.com", applicationId: "app-1" },
        "mini",
      );
      expect("signInId" in forgeBrowser).toBe(true);

      await handlers["inf:forges:sign-in-key"](
        { kind: "gitlab", address: "gitlab.com", key: "tok-1" },
        "mini",
      );
      await handlers["inf:forges:sign-in-cli"]("github.com", "mini");
      await handlers["inf:forges:cancel"]("mini");
      await handlers["inf:forges:commit-identity"](
        "github.com",
        { name: "Mini Example", email: "mini@example.invalid" },
        "b".repeat(64),
        "mini",
      );
      await handlers["inf:forges:sign-out"]("github.com", "mini");

      const channels = asked.map((call) => call.channel);
      expect(channels).toContain("inf:sign-ins:custom-profiles");
      expect(channels).toContain("inf:sign-ins:custom-address");
      expect(channels).toContain("inf:sign-ins:custom-review");
      expect(channels).toContain("inf:sign-ins:custom-check");
      expect(channels).toContain("inf:sign-ins:custom-discover");
      expect(channels).toContain("inf:sign-ins:custom-cancel");
      expect(channels).toContain("inf:sign-ins:custom-save");
      expect(channels).toContain("inf:sign-ins:custom-recheck");
      expect(channels).toContain("inf:sign-ins:start");
      expect(channels).toContain("inf:sign-ins:forge");
      expect(channels).toContain("inf:sign-ins:forge-browser");
      expect(channels).toContain("inf:sign-ins:forge-key");
      expect(channels).toContain("inf:sign-ins:forge-cli");
      expect(channels).toContain("inf:sign-ins:cancel");
      expect(asked).toContainEqual({
        deviceId: "mini",
        channel: "inf:sign-ins:commit-identity",
        args: [
          "github.com",
          { name: "Mini Example", email: "mini@example.invalid" },
          "b".repeat(64),
        ],
      });
      expect(channels).toContain("inf:sign-ins:forge-out");
      expect(homeCalls).toEqual([]);

      const enterpriseAdd = await handlers["inf:accounts:add"]("github-copilot", "oauth", {
        deviceId: "mini",
        enterpriseHost: "acme.ghe.com",
      });
      expect("signInId" in enterpriseAdd).toBe(true);
      const enterpriseOrder = asked.find(
        (call) =>
          call.channel === "inf:sign-ins:start" &&
          (call.args[0] as { enterpriseHost?: string } | undefined)?.enterpriseHost ===
            "acme.ghe.com",
      );
      expect(enterpriseOrder).toBeDefined();
      expect(homeCalls).toEqual([]);

      await expect(
        handlers["inf:accounts:sign-in"]("unknown-account", { deviceId: "mini" }),
      ).rejects.toThrow("Mac mini has no account with that id");
      expect(homeCalls).toEqual([]);
    } finally {
      signIns.dispose();
    }
  });

  it.each([true, false])(
    "INF-8793: a new account on a paired computer asks where to use it when a home account is connected: %s",
    async (connected) => {
      const { signIns, events } = makeDeviceSignIns(["account-use-on"]);
      const { services } = makeServices(signIns, [
        { ...MINI_ACCOUNT, id: "acct-home", label: "Studio Codex", connected },
      ]);
      const handlers = signInActionHandlers(services, {
        stoppable: () => {
          throw new Error("Remote sign-in cannot use a home auth prompt");
        },
        reapplyCustomFile: () => {},
      });
      try {
        signIns.changed(MINI.id, { ...MINI_SIGN_INS, accounts: [] });
        const started = await handlers["inf:accounts:add"]("openai-codex", "oauth", {
          deviceId: MINI.id,
        });
        if (!("signInId" in started)) throw new Error("Expected a paired sign-in");
        const step = { kind: "ended", outcome: "signed-in", accountId: MINI_ACCOUNT.id } as const;
        signIns.step(MINI.id, { signInId: started.signInId, step });
        const ended = events.at(-1);
        expect(ended).toMatchObject({ signInId: started.signInId, deviceId: MINI.id, step });
        if (connected) expect(ended).toHaveProperty("askUseOn", true);
        else expect(ended).not.toHaveProperty("askUseOn");
      } finally {
        signIns.dispose();
      }
    },
  );

  it("refuses actions for an out-of-reach computer without mutating home state", async () => {
    const { signIns } = makeDeviceSignIns([], false);
    const { services, homeCalls } = makeServices(signIns);
    const handlers = signInActionHandlers(services, {
      stoppable: (run) =>
        run({
          prompt: async () => "",
          notify: () => {},
          openExternal: async () => {},
          signal: new AbortController().signal,
        }),
      reapplyCustomFile: () => {},
    });
    try {
      await expect(
        handlers["inf:accounts:add"]("openai-codex", "oauth", { deviceId: "mini" }),
      ).rejects.toThrow("Mac mini is out of reach");
      await expect(handlers["inf:accounts:custom:profiles"]("mini")).rejects.toThrow(
        "Mac mini is out of reach",
      );
      expect(homeCalls).toEqual([]);
    } finally {
      signIns.dispose();
    }
  });

  it("carries Copilot Enterprise host on inf:sign-ins:start when supported and refuses in words without the change", async () => {
    const older = makeDeviceSignIns([]);
    const newer = makeDeviceSignIns(["computer-sign-in-enterprise-host"]);
    try {
      await expect(
        older.signIns.start("mini", "github-copilot", "oauth", undefined, "acme.ghe.com"),
      ).rejects.toThrow("Update Infinitary on Mac mini to sign in with GitHub Enterprise there.");
      expect(older.asked).toHaveLength(0);

      const started = await newer.signIns.start(
        "mini",
        "github-copilot",
        "oauth",
        undefined,
        "acme.ghe.com",
      );
      expect(started.signInId).toBeTruthy();
      expect(newer.asked).toHaveLength(1);
      expect(newer.asked[0]?.channel).toBe("inf:sign-ins:start");
      expect(newer.asked[0]?.args[0]).toMatchObject({
        providerId: "github-copilot",
        type: "oauth",
        enterpriseHost: "acme.ghe.com",
      });
    } finally {
      older.signIns.dispose();
      newer.signIns.dispose();
    }
  });

  it("passes enterpriseHost from inf:sign-ins:start into AccountVault.add on the work computer", async () => {
    const add = vi.fn(async () => ({ id: "acct-ghe" }));
    const tell = vi.fn(async () => {});
    const host = new SignInHost({
      accounts: {
        vault: { add } as never,
        providers: () => [],
        allowance: () => null,
        readAllowance: async () => null,
        setKeepGoingOnCredits: () => {},
        noteCutOff: () => {},
        close: async () => {},
      } as never,
      forges: {
        view: () => HOME_FORGES,
        start: () => {},
        startBrowser: () => {},
        signInWithKey: async () => ({ ok: true, host: "github.com", login: "octocat" }),
        signInWithCli: async () => ({ ok: true, host: "github.com", login: "octocat" }),
        signOut: () => {},
        cancel: () => {},
      } as never,
      tell,
      log: () => {},
    });

    await host.answer("inf:sign-ins:start", [
      {
        signInId: "si-ghe-1",
        providerId: "github-copilot",
        type: "oauth",
        enterpriseHost: "acme.ghe.com",
      },
    ]);
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add).toHaveBeenCalledWith("github-copilot", "oauth", expect.anything(), {
      enterpriseHost: "acme.ghe.com",
    });
  });

  // Approved work-computer plan, part 2: a work computer's row signs in with
  // another Google account there, refused in words by a computer without the change.
  it("carries Sign in with another account to that computer's inf:sign-ins:start only when it lists the change", async () => {
    const stoppable = {
      stoppable: <T>(run: (bridge: never) => Promise<T>) => run({} as never),
      reapplyCustomFile: () => {},
    };
    const older = makeDeviceSignIns(["computer-sign-in-enterprise-host"]);
    const newer = makeDeviceSignIns(["computer-sign-in-another"]);
    try {
      await older.signIns.refresh("mini");
      await newer.signIns.refresh("mini");
      older.asked.length = 0;
      newer.asked.length = 0;
      const olderHandlers = signInActionHandlers(makeServices(older.signIns).services, stoppable);
      const newerHandlers = signInActionHandlers(makeServices(newer.signIns).services, stoppable);

      await expect(
        olderHandlers["inf:accounts:sign-in"]("acct-mini-1", { another: true, deviceId: "mini" }),
      ).rejects.toThrow(
        "Update Infinitary on Mac mini to sign in with another Google account there.",
      );
      expect(older.asked).toHaveLength(0);

      const again = await newerHandlers["inf:accounts:sign-in"]("acct-mini-1", {
        deviceId: "mini",
      });
      expect("signInId" in again).toBe(true);
      expect(newer.asked[0]?.args[0]).not.toHaveProperty("another");
      const another = await newerHandlers["inf:accounts:sign-in"]("acct-mini-1", {
        another: true,
        deviceId: "mini",
      });
      expect("signInId" in another).toBe(true);
      const starts = newer.asked.filter((call) => call.channel === "inf:sign-ins:start");
      expect(starts).toHaveLength(2);
      expect(starts[1]?.args[0]).toMatchObject({
        providerId: "openai-codex",
        accountId: "acct-mini-1",
        another: true,
      });
    } finally {
      older.signIns.dispose();
      newer.signIns.dispose();
    }
  });

  // Review of the approved work-computer plan, part 2: an out-of-reach computer's
  // version is unknown, so a sign-in that needs a change there says it is out of reach.
  it("says an out-of-reach computer is out of reach for a sign-in that needs a change there", async () => {
    const offline = makeDeviceSignIns([], false, false);
    try {
      await expect(
        offline.signIns.start(
          "mini",
          "google-antigravity",
          "oauth",
          "acct-mini-1",
          undefined,
          false,
          true,
        ),
      ).rejects.toThrow("Mac mini is out of reach, so no sign-in started.");
      await expect(
        offline.signIns.start("mini", "github-copilot", "oauth", undefined, "acme.ghe.com"),
      ).rejects.toThrow("Mac mini is out of reach, so no sign-in started.");
      expect(offline.asked).toHaveLength(0);
    } finally {
      offline.signIns.dispose();
    }
  });

  // Outside report #508: a computer that was only briefly out of reach was told to update
  // Infinitary, since the home reports no version for a computer with no connection up.
  it("says an out-of-reach computer is out of reach for custom API and account actions, not to update it", async () => {
    const offline = makeDeviceSignIns([], false, false);
    const { services, homeCalls } = makeServices(offline.signIns);
    const handlers = signInActionHandlers(services, {
      stoppable: (run) =>
        run({
          prompt: async () => "",
          notify: () => {},
          openExternal: async () => {},
          signal: new AbortController().signal,
        }),
      reapplyCustomFile: () => {},
    });
    const sentence = "Mac mini is out of reach, so nothing was sent.";
    try {
      await expect(
        handlers["inf:accounts:custom:address"]("https://api.acme.example/v1", "mini"),
      ).rejects.toThrow(sentence);
      const { signIns } = offline;
      await expect(
        signIns.forgeWithKey("mini", { kind: "gitlab", address: "gitlab.acme.example", key: "k" }),
      ).rejects.toThrow(sentence);
      await expect(signIns.keepGoing("mini", "acct-mini-1", true)).rejects.toThrow(sentence);
      await expect(signIns.setAllowanceReader("mini", "acct-mini-1", "quota")).rejects.toThrow(
        sentence,
      );
      await expect(signIns.checkAllowanceReader("mini", "quota")).rejects.toThrow(sentence);
      await expect(signIns.setUseOn("mini", "acct-mini-1", null)).rejects.toThrow(sentence);
      await expect(signIns.setRefusal("mini", "acct-mini-1", true)).rejects.toThrow(sentence);
      await expect(
        signIns.setAccount("mini", {
          kind: "set-enabled",
          accountId: "acct-mini-1",
          enabled: false,
        }),
      ).rejects.toThrow(sentence);
      await expect(signIns.allowNewProject("mini", "acct-mini-1", "infinitary")).rejects.toThrow(
        "Mac mini is out of reach.",
      );
      expect(offline.asked).toHaveLength(0);
      expect(homeCalls).toEqual([]);
    } finally {
      offline.signIns.dispose();
    }
  });

  it("signs a work computer's own Antigravity account in with another account when inf:sign-ins:start says so", async () => {
    const signIn = vi.fn(async (_accountId: string, _bridge: unknown, _another?: boolean) => {});
    const host = new SignInHost({
      accounts: {
        vault: {
          get: () => ({ id: "acct-agy", providerId: "google-antigravity" }),
          signIn,
        } as never,
        providers: () => [],
        allowance: () => null,
        readAllowance: async () => null,
        setKeepGoingOnCredits: () => {},
        noteCutOff: () => {},
        close: async () => {},
      } as never,
      forges: { view: () => HOME_FORGES } as never,
      homeChanges: () => ["antigravity-on-computers", "computer-sign-in-another"],
      tell: vi.fn(async () => {}),
      log: () => {},
    });

    await host.answer("inf:sign-ins:start", [
      {
        signInId: "si-agy-1",
        providerId: "google-antigravity",
        type: "oauth",
        accountId: "acct-agy",
      },
    ]);
    await host.answer("inf:sign-ins:start", [
      {
        signInId: "si-agy-2",
        providerId: "google-antigravity",
        type: "oauth",
        accountId: "acct-agy",
        another: true,
      },
    ]);
    await vi.waitFor(() => expect(signIn).toHaveBeenCalledTimes(2));
    expect(signIn.mock.calls.map((call) => [call[0], call[2]])).toEqual([
      ["acct-agy", false],
      ["acct-agy", true],
    ]);
  });

  it("routes all 18 inf:devices:* aliases through CoreDispatcher to the unified handlers", async () => {
    const { signIns, asked } = makeDeviceSignIns(["computer-forge-servers"]);
    await signIns.refresh("mini");
    asked.length = 0;

    const { services } = makeServices(signIns);
    const dispatch = createCoreDispatcher({
      services,
      host: {
        app: { version: "1.0.0", platform: "darwin" },
        openExternal: async () => {},
      } as never,
      emit: () => {},
    });

    try {
      const started = await dispatch("inf:devices:sign-in", ["mini", "openai-codex", "oauth"]);
      expect(started.signInId).toBeTruthy();
      signIns.step("mini", {
        signInId: started.signInId,
        step: {
          kind: "prompt",
          prompt: { promptId: "p1", providerId: "openai-codex", message: "Code", kind: "text" },
        },
      });
      await expect(
        dispatch("inf:devices:sign-in:answer", [started.signInId, "p1", "1234"]),
      ).resolves.toEqual({ ok: true });
      await expect(dispatch("inf:devices:sign-in:cancel", [started.signInId])).resolves.toEqual({
        ok: true,
      });
      await expect(dispatch("inf:devices:sign-out", ["mini", "acct-mini-1"])).resolves.toEqual({
        ok: true,
      });

      const forgeStarted = await dispatch("inf:devices:forge-sign-in", ["mini", "github.com"]);
      expect(forgeStarted.signInId).toBeTruthy();
      await expect(
        dispatch("inf:devices:forge-sign-in-cli", ["mini", "github.com"]),
      ).resolves.toEqual({
        ok: true,
        host: "github.com",
      });
      await expect(
        dispatch("inf:devices:forge-sign-in-key", [
          "mini",
          { kind: "gitlab", address: "gitlab.com", key: "tok-1" },
        ]),
      ).resolves.toEqual({ ok: true, host: "gitlab.com" });
      const browserStarted = await dispatch("inf:devices:forge-sign-in-browser", [
        "mini",
        { kind: "gitlab", address: "gitlab.com", applicationId: "gitlab_app_1234567890" },
      ]);
      expect(browserStarted.signInId).toBeTruthy();
      await expect(dispatch("inf:devices:forge-sign-out", ["mini", "github.com"])).resolves.toEqual(
        {
          ok: true,
        },
      );

      await expect(
        dispatch("inf:devices:custom:address", ["mini", "https://api.acme.example/v1"]),
      ).resolves.toMatchObject({ destination: "https://api.acme.example/v1" });
      await expect(dispatch("inf:devices:custom:profiles", ["mini"])).resolves.toEqual([]);
      await expect(
        dispatch("inf:devices:custom:review", ["mini", "https://api.acme.example/v1", "public"]),
      ).resolves.toMatchObject({ destination: "https://api.acme.example/v1" });
      await expect(
        dispatch("inf:devices:custom:connect", [
          "mini",
          {
            label: "Acme",
            protocol: "openai-completions",
            baseUrl: "https://api.acme.example/v1",
            key: "",
            noKey: true,
            headers: [],
            approvedDestination: "https://api.acme.example/v1",
            unencryptedLocalApproved: false,
            allowStorageDefault: false,
            storageApproved: false,
            models: [],
          },
        ]),
      ).resolves.toMatchObject({ view: CUSTOM_VIEW });
      await expect(dispatch("inf:devices:custom:check", ["mini", "d1", "m1"])).resolves.toEqual(
        CUSTOM_VIEW,
      );
      await expect(dispatch("inf:devices:custom:discover", ["mini", "d1"])).resolves.toEqual([]);
      await expect(dispatch("inf:devices:custom:cancel", ["mini", "d1"])).resolves.toEqual({
        ok: true,
      });
      await expect(dispatch("inf:devices:custom:save", ["mini", "d1", false])).resolves.toEqual(
        CUSTOM_VIEW,
      );
      await expect(dispatch("inf:devices:custom:recheck", ["mini", "custom-1"])).resolves.toEqual(
        CUSTOM_VIEW,
      );

      const channels = asked.map((call) => call.channel);
      for (const expected of [
        "inf:sign-ins:start",
        "inf:sign-ins:answer",
        "inf:sign-ins:cancel",
        "inf:sign-ins:remove",
        "inf:sign-ins:forge",
        "inf:sign-ins:forge-cli",
        "inf:sign-ins:forge-key",
        "inf:sign-ins:forge-browser",
        "inf:sign-ins:forge-out",
        "inf:sign-ins:custom-address",
        "inf:sign-ins:custom-profiles",
        "inf:sign-ins:custom-review",
        "inf:sign-ins:custom-connect",
        "inf:sign-ins:custom-check",
        "inf:sign-ins:custom-discover",
        "inf:sign-ins:custom-cancel",
        "inf:sign-ins:custom-save",
        "inf:sign-ins:custom-recheck",
      ]) {
        expect(channels).toContain(expected);
      }
    } finally {
      signIns.dispose();
    }
  });
});
