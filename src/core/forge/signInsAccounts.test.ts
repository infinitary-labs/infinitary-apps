import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ForgesView } from "@shared/forges";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { chooseRepoAccount, type Reach } from "./repoAccountChoice";
import { RepoAccounts } from "./repoAccounts";
import {
  type ForgeDeviceCode,
  type ForgeDeviceResult,
  type ForgeHealthChange,
  type ForgeSignInProvider,
  ForgeSignInStore,
  ForgeSignIns,
} from "./signIns";

/**
 * Issue 585 (outside request): a person with several GitHub accounts needs
 * each repository to act as the account that owns it. These tests hold the
 * store's layout, the add-an-account flow and the repository-to-account choice.
 */

const CODE: ForgeDeviceCode = {
  deviceCode: "dev",
  userCode: "WDJB-MJHT",
  verificationUri: "https://github.com/login/device",
  expiresInS: 900,
  intervalS: 5,
};

const LOGINS: Record<string, string> = { gho_work: "work-account", gho_home: "home-account" };

function twoAccountHarness(token: { next: string }) {
  const root = join(scratchDir("infinitary-accounts-"), "forges");
  const store = new ForgeSignInStore(root);
  const pushed: ForgesView[] = [];
  const changes: ForgeHealthChange[] = [];
  // Tokens the host no longer accepts.
  const lapsed = new Set<string>();
  const provider: ForgeSignInProvider = {
    host: "github.com",
    name: "GitHub",
    start: async () => CODE,
    wait: async () =>
      ({ outcome: "signed-in", token: token.next, scopes: ["repo"] }) as ForgeDeviceResult,
    whoAmI: async (given) =>
      lapsed.has(given)
        ? { state: "rejected", status: 401 }
        : { state: "ok", login: LOGINS[given] ?? "unknown" },
  };
  const signIns = new ForgeSignIns({
    store,
    providers: [provider],
    projectsOn: () => 0,
    push: (view) => pushed.push(view),
    onHealthChange: (change) => changes.push(change),
    now: () => 1_000,
  });
  return { root, store, signIns, pushed, changes, lapsed };
}

async function settled(pushed: ForgesView[], predicate: (view: ForgesView) => boolean) {
  for (let i = 0; i < 200; i++) {
    const last = pushed.at(-1);
    if (last && last.flow === null && predicate(last)) return last;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the view never settled");
}

describe("the store with several accounts", () => {
  it("keeps the default at the host's own file and another account in its own private folder", () => {
    const root = join(scratchDir("infinitary-accounts-"), "forges");
    const store = new ForgeSignInStore(root);
    store.write("github.com", {
      token: "gho_work",
      scopes: [],
      login: "work-account",
      createdAt: 1,
    });
    store.write("github.com/Home-Account", {
      token: "gho_home",
      scopes: [],
      login: "Home-Account",
      createdAt: 2,
    });
    expect(existsSync(join(root, "github.com", "sign-in.json"))).toBe(true);
    const extra = join(root, "github.com", "accounts", "home-account");
    expect(statSync(extra).mode & 0o777).toBe(0o700);
    expect(statSync(join(extra, "sign-in.json")).mode & 0o777).toBe(0o600);
    expect(store.accountKeys("github.com")).toEqual(["github.com", "github.com/home-account"]);
  });

  it("swaps the default with another account, each keeping its own sign-in", () => {
    const root = join(scratchDir("infinitary-accounts-"), "forges");
    const store = new ForgeSignInStore(root);
    store.write("github.com", {
      token: "gho_work",
      scopes: [],
      login: "work-account",
      createdAt: 1,
    });
    store.write("github.com/home-account", {
      token: "gho_home",
      scopes: [],
      login: "home-account",
      createdAt: 2,
    });
    store.makeDefault("github.com", "home-account");
    expect(store.read("github.com")).toMatchObject({ token: "gho_home", login: "home-account" });
    expect(store.read("github.com/work-account")).toMatchObject({ token: "gho_work" });
    expect(store.extraLogins("github.com")).toEqual(["work-account"]);
  });

  it("promotes another account when the default's sign-in goes, so the host keeps a sign-in file", () => {
    const root = join(scratchDir("infinitary-accounts-"), "forges");
    const store = new ForgeSignInStore(root);
    store.write("github.com", {
      token: "gho_work",
      scopes: [],
      login: "work-account",
      createdAt: 1,
    });
    store.write("github.com/home-account", {
      token: "gho_home",
      scopes: [],
      login: "home-account",
      createdAt: 2,
    });
    store.removeAccount("github.com");
    expect(
      JSON.parse(readFileSync(join(root, "github.com", "sign-in.json"), "utf8")),
    ).toMatchObject({
      token: "gho_home",
    });
    expect(store.extraLogins("github.com")).toEqual([]);
  });

  it("refuses an account name that would leave the host's folder", () => {
    const store = new ForgeSignInStore(join(scratchDir("infinitary-accounts-"), "forges"));
    expect(() => store.dirFor("github.com/..")).toThrow();
    expect(() => store.dirFor("github.com/a/b")).toThrow();
  });
});

describe("adding another account", () => {
  it("signs in a second login beside the default and lists both", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    token.next = "gho_home";
    await signIns.signIn("github.com", { add: true });
    const view = await settled(pushed, (next) => next.signIns.length === 2);
    expect(view.signIns.map((row) => [row.login, row.extra === true])).toEqual([
      ["work-account", false],
      ["home-account", true],
    ]);
    expect(JSON.stringify(view)).not.toContain("gho_");
  });

  it("refuses the same login twice, naming it", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed, store } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    await signIns.signIn("github.com", { add: true });
    const view = await settled(pushed, (next) => next.ended?.already !== undefined);
    expect(view.ended).toMatchObject({ end: "failed", already: "work-account", add: true });
    expect(store.extraLogins("github.com")).toEqual([]);
  });

  it("signs the default out alone, and the other account takes its place", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    token.next = "gho_home";
    await signIns.signIn("github.com", { add: true });
    await settled(pushed, (view) => view.signIns.length === 2);
    signIns.signOut("github.com");
    const view = await settled(pushed, (next) => next.signIns.length === 1);
    expect(view.signIns[0]).toMatchObject({ login: "home-account" });
    expect(view.signIns[0]?.extra).not.toBe(true);
  });

  it("refuses a plain sign-in as a login the host holds, instead of replacing the default's sign-in", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed, store } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    token.next = "gho_home";
    await signIns.signIn("github.com", { add: true });
    await settled(pushed, (view) => view.signIns.length === 2);
    // The browser is signed in as the extra account, and the person pressed plain Sign in.
    await signIns.signIn("github.com");
    const view = await settled(pushed, (next) => next.ended?.already !== undefined);
    expect(view.ended).toMatchObject({ end: "failed", already: "home-account" });
    expect(store.read("github.com")).toMatchObject({ login: "work-account" });
  });

  it("moves each account's own card with it when the default signs out", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed, changes } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    token.next = "gho_home";
    await signIns.signIn("github.com", { add: true });
    await settled(pushed, (view) => view.signIns.length === 2);
    changes.length = 0;
    signIns.signOut("github.com");
    await settled(pushed, (next) => next.signIns.length === 1);
    // The host stays signed in as the promoted account; its extra place is cleared.
    expect(changes.filter((change) => change.to === "none" && !change.login)).toEqual([]);
    expect(changes).toContainEqual(
      expect.objectContaining({ login: "home-account", from: "ok", to: "none" }),
    );
  });

  it("makes a lapsed account's card and the host's follow it when it becomes the default", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed, changes, lapsed } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    token.next = "gho_home";
    await signIns.signIn("github.com", { add: true });
    await settled(pushed, (view) => view.signIns.length === 2);
    lapsed.add("gho_home");
    await signIns.checkNow("github.com", "home-account");
    expect(changes.at(-1)).toMatchObject({ login: "home-account", to: "needs_reauth" });
    changes.length = 0;
    signIns.makeDefault("github.com", "home-account");
    // The lapsed account leaves its extra place and the host now needs signing in again.
    expect(changes).toContainEqual(
      expect.objectContaining({ login: "home-account", from: "needs_reauth", to: "none" }),
    );
    const host = changes.find((change) => change.login === undefined);
    expect(host).toMatchObject({ host: "github.com", from: "ok", to: "needs_reauth" });
    // The old default is still signed in, now under its own account key.
    const view = signIns.view();
    expect(view.signIns.map((row) => [row.login, row.extra === true, row.state])).toEqual([
      ["home-account", false, "needs_reauth"],
      ["work-account", true, "ok"],
    ]);
  });

  it("refuses GitHub CLI's login when the host already holds it as another account", async () => {
    const token = { next: "gho_work" };
    const { signIns, pushed, store } = twoAccountHarness(token);
    await signIns.signIn("github.com");
    await settled(pushed, (view) => view.signIns.length === 1);
    token.next = "gho_home";
    await signIns.signIn("github.com", { add: true });
    await settled(pushed, (view) => view.signIns.length === 2);
    const cli = {
      find: () => "/usr/bin/gh",
      token: async () => ({ token: "gho_home" }),
    };
    const withCli = new ForgeSignIns({
      store,
      providers: [
        {
          host: "github.com",
          name: "GitHub",
          start: async () => CODE,
          wait: async () => ({ outcome: "signed-in", token: "x", scopes: [] }) as ForgeDeviceResult,
          whoAmI: async (given: string) => ({ state: "ok", login: LOGINS[given] ?? "unknown" }),
        },
      ],
      projectsOn: () => 0,
      push: () => {},
      onHealthChange: () => {},
      now: () => 1_000,
      cli: cli as never,
    });
    expect(await withCli.signInWithCli("github.com")).toEqual({
      ok: false,
      problem: "same-account",
      host: "github.com",
    });
    expect(store.read("github.com")).toMatchObject({ login: "work-account" });
  });
});

describe("the repository's account", () => {
  const reaches = (table: Record<string, Reach>) => async (login: string) => table[login] ?? "none";
  const accounts = [
    { login: "work-account", isDefault: true },
    { login: "home-account", isDefault: false },
  ];

  it("picks the account named like the owner without reading", async () => {
    expect(
      await chooseRepoAccount({
        owner: "Home-Account",
        accounts,
        reach: async () => {
          throw new Error("no read expected");
        },
      }),
    ).toBe("home-account");
  });

  it("keeps the default when it can push, else the account that can (the private repository of the second account)", async () => {
    const both = reaches({ "work-account": "push", "home-account": "push" });
    expect(await chooseRepoAccount({ owner: "some-org", accounts, reach: both })).toBe(
      "work-account",
    );
    const second = reaches({ "work-account": "none", "home-account": "push" });
    expect(await chooseRepoAccount({ owner: "some-org", accounts, reach: second })).toBe(
      "home-account",
    );
  });

  it("falls back to an account that can read, and decides nothing when the host could not be asked", async () => {
    const read = reaches({ "work-account": "none", "home-account": "read" });
    expect(await chooseRepoAccount({ owner: "some-org", accounts, reach: read })).toBe(
      "home-account",
    );
    const unknown = reaches({ "work-account": "unknown", "home-account": "unknown" });
    expect(
      await chooseRepoAccount({ owner: "some-org", accounts, reach: unknown }),
    ).toBeUndefined();
  });

  it("waits while the default's reach is unknown, since a weaker account would then be saved for good", async () => {
    const mixed = reaches({ "work-account": "unknown", "home-account": "push" });
    expect(await chooseRepoAccount({ owner: "some-org", accounts, reach: mixed })).toBeUndefined();
    const defaultPushes = reaches({ "work-account": "push", "home-account": "unknown" });
    expect(await chooseRepoAccount({ owner: "some-org", accounts, reach: defaultPushes })).toBe(
      "work-account",
    );
  });

  it("saves one lower-case line per repository for the git helper, and forgets it on null", () => {
    const root = join(scratchDir("infinitary-accounts-"), "forges");
    const store = new ForgeSignInStore(root);
    store.write("github.com", {
      token: "gho_work",
      scopes: [],
      login: "work-account",
      createdAt: 1,
    });
    const repos = new RepoAccounts(store);
    repos.set("github.com", "Some-Org", "Private.git", "Home-Account");
    expect(readFileSync(join(root, "github.com", "repo-accounts"), "utf8")).toBe(
      "some-org/private\thome-account\n",
    );
    expect(repos.get("github.com", "some-org", "private")).toBe("home-account");
    repos.set("github.com", "some-org", "private", null);
    expect(existsSync(join(root, "github.com", "repo-accounts"))).toBe(false);
  });
});
