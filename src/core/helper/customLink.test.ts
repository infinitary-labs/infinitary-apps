// INA-12: a work computer keeps the inverse link and removes it with its connection.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CustomApiView } from "@shared/customApi";
import type { CustomLinkMirror } from "@shared/customLink";
import { afterEach, describe, expect, it } from "vitest";
import { customLinkMirrorFile } from "../customLinks/customLinkStore";
import type { HeldForges } from "./forges";
import { SignInHost } from "./signIns";

/**
 * Intent: INA-12's requirement that removing or disconnecting a work
 * computer's own custom connection removes the inverse link it holds, and
 * that it reports its inverse links only to a home that lists the change
 * (`src/shared/contract-changes/custom-link.md`).
 * Real parts: the helper's `SignInHost` order handling, its report shape and
 * the file-backed mirror store. Stand-ins: the account vault's custom-save
 * outcome, replaced by a state value the test changes, and the home link,
 * called directly.
 */

const REMOTE = "fm-custom-88c3cd5180626d69";
const HOME = "fm-custom-173241c7acccedc0";
const MIRROR: CustomLinkMirror = {
  remoteProviderId: REMOTE,
  homeProviderId: HOME,
  models: [
    {
      homeModelId: "accounts/fireworks/models/glm-5.3-flash",
      remoteModelId: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
    },
  ],
};

const FIREWORKS = "https://api.fireworks.ai/inference/v1";
const savedViews: CustomApiView[] = [
  {
    accountId: "acct-mini",
    label: "Mini Fireworks",
    baseUrl: FIREWORKS,
    mode: "public",
    protocol: "openai-completions",
    keyPresent: true,
    noKey: false,
    headers: [],
    enabled: true,
    allowStorageDefault: false,
    certificates: [],
    models: [
      {
        id: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
        context: 131072,
        output: 16384,
        checked: true,
        state: "checked",
      },
    ],
  },
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world(homeChanges: () => readonly string[]) {
  const dir = mkdtempSync(join(tmpdir(), "infinitary-helper-link-"));
  dirs.push(dir);
  const store = customLinkMirrorFile(join(dir, "custom-links.json"));
  const views: CustomApiView[] = [];
  let saved = savedViews;
  const removed: string[] = [];
  const host = new SignInHost({
    accounts: {
      vault: {
        views: async () => [],
        customViews: () => views,
        availableModelsByAccount: () => [],
        get: (accountId: string) =>
          accountId === "acct-mini" ? { id: accountId, providerId: REMOTE } : undefined,
        remove: async (accountId: string) => {
          removed.push(accountId);
          return null;
        },
        customReplacement: (draftId: string) =>
          draftId === "draft-edit" ? "acct-mini" : undefined,
        customEditedFrom: (draftId: string) => (draftId === "draft-edit" ? "acct-mini" : undefined),
        customSave: async () => {
          views.splice(0, views.length, ...saved);
          return { id: "acct-new" };
        },
        reapplyCustomHome: () => [],
        swept: async () => {},
      },
      providers: () => [],
      allowance: () => null,
      readAllowance: async () => null,
      setKeepGoingOnCredits: () => {},
      noteCutOff: () => {},
      recordClaudeRateLimit: () => {},
      checkReader: async () => ({ ok: false, reason: "reader_failed" }),
      setAllowanceReader: () => {},
      accountList: () => undefined,
      close: () => {},
    } as never,
    forges: {
      view: () => ({ signIns: [], hosts: [], servers: [] }),
      cancel: () => {},
    } as unknown as HeldForges,
    tell: async () => ({ ok: true }),
    log: () => {},
    homeChanges,
    customLinks: store,
  });
  return {
    host,
    store,
    removed,
    views,
    setSaved: (next: CustomApiView[]) => {
      saved = next;
    },
  };
}

describe("a work computer keeping inverse links to the home's custom connections", () => {
  it("saves, reports and clears an inverse link only for a home that lists the change", async () => {
    let changes: readonly string[] = ["custom-link"];
    const { host, store } = world(() => changes);
    try {
      await host.answer("inf:sign-ins:custom-link", [REMOTE, MIRROR]);
      expect(store.read()).toEqual([MIRROR]);
      expect((await host.list()).customLinks).toEqual([MIRROR]);

      changes = [];
      expect((await host.list()).customLinks).toBeUndefined();

      await host.answer("inf:sign-ins:custom-link", [REMOTE, null]);
      expect(store.read()).toEqual([]);
      changes = ["custom-link"];
      expect((await host.list()).customLinks).toBeUndefined();
    } finally {
      await host.close();
    }
  });

  it("rejects a mirror for another connection", async () => {
    const { host, store } = world(() => ["custom-link"]);
    try {
      await expect(
        host.answer("inf:sign-ins:custom-link", ["fm-custom-0000000000000001", MIRROR]),
      ).rejects.toThrow("Rejected inf:sign-ins:custom-link: malformed request");
      expect(store.read()).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("removes the inverse link when its own custom connection is removed", async () => {
    const { host, store, removed } = world(() => ["custom-link"]);
    try {
      await host.answer("inf:sign-ins:custom-link", [REMOTE, MIRROR]);
      expect(store.read()).toEqual([MIRROR]);
      await host.answer("inf:sign-ins:remove", [{ accountId: "acct-mini" }]);
      expect(removed).toEqual(["acct-mini"]);
      expect(store.read()).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("removes the inverse link when its own custom connection's address or protocol changes on save", async () => {
    const { host, store, setSaved, views } = world(() => ["custom-link"]);
    try {
      await host.answer("inf:sign-ins:custom-link", [REMOTE, MIRROR]);
      expect(store.read()).toEqual([MIRROR]);
      setSaved([
        {
          ...savedViews[0]!,
          accountId: "acct-new",
          baseUrl: "https://api.fireworks.ai/inference/v2",
        },
      ]);
      // A changed canonical address saves a new connection with a new provider id.
      views.splice(0, views.length, savedViews[0]!);
      const view = await host.answer("inf:sign-ins:custom-save", ["draft-edit", false]);
      expect(view).toMatchObject({ accountId: "acct-new" });
      expect(store.read()).toEqual([]);
    } finally {
      await host.close();
    }
  });
});
