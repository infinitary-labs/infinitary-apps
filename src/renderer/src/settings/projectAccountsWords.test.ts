import { accountKeyOn } from "@shared/accountKeys";
import type { AccountView } from "@shared/accounts";
import { deviceSignInsSchema } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { projectAccountNote, projectAccountRow } from "./projectAccountsWords";

/**
 * A project's Account row (docs/subscriptions-tab.md, "A project's
 * Account"): the menu offers only accounts whose Use on includes the
 * project, and the account a project fixed is explained when it cannot run
 * work. Three accounts as the fixed-account plan names them.
 */
const NOW = Date.UTC(2026, 11, 3, 12, 0);

const account = (id: string, label: string, extra: Partial<AccountView> = {}): AccountView => ({
  id,
  providerId: "anthropic-claude",
  kind: "subscription_oauth",
  label,
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
  ...extra,
});

const codex = account("acct_codex", "Personal", { providerId: "openai-codex" });
const claudeA = account("acct_a", "Work");
const claudeB = account("acct_b", "Studio");

const mini = (accounts: AccountView[]) =>
  deviceSignInsSchema.parse({
    deviceId: "mini",
    name: "Mac mini",
    onThisMac: false,
    reach: "in-reach",
    signIns: {
      providers: [
        {
          id: "anthropic-claude",
          name: "Claude",
          tier: "subscription",
          authTypes: ["oauth"],
          connected: true,
          billedPerToken: false,
        },
      ],
      accounts,
      quota: { generatedAt: new Date(NOW).toISOString(), fetchedAt: NOW, providers: [] },
    },
  });

describe("the project page's Account row", () => {
  it("offers every account its Use on allows when the project fixed none", () => {
    const row = projectAccountRow([codex, claudeA, claudeB], [], "proj-p", undefined);
    expect(row?.offered.map(({ key }) => key)).toEqual(["acct_codex", "acct_a", "acct_b"]);
    expect(row?.fixed).toBeUndefined();
  });

  it("offers only accounts whose Use on includes the project", () => {
    const limited = { ...claudeA, useOn: ["proj-other"] };
    const row = projectAccountRow([codex, limited, claudeB], [], "proj-p", undefined);
    expect(row?.offered.map(({ key }) => key)).toEqual(["acct_codex", "acct_b"]);
  });

  it("offers a computer's account by the key its work is routed by", () => {
    const row = projectAccountRow([claudeA], [mini([claudeB])], "proj-p", undefined);
    expect(row?.offered.map(({ key }) => key)).toContain(accountKeyOn("mini", "acct_b"));
  });

  it("shows no row when no account is left to choose and none is fixed", () => {
    expect(projectAccountRow([claudeA], [], "proj-p", undefined)).toBeUndefined();
  });

  it("names the fixed account ready when the menu offers it", () => {
    const row = projectAccountRow([codex, claudeA, claudeB], [], "proj-p", "acct_b");
    expect(row?.fixed).toMatchObject({ key: "acct_b", state: "ready" });
    expect(row?.fixed?.name).toContain("Studio");
  });

  it("says the fixed account is gone once it is removed, and still shows the row", () => {
    const row = projectAccountRow([claudeA], [], "proj-p", "acct_removed");
    expect(row?.fixed).toEqual({
      key: "acct_removed",
      name: "the account chosen for this project",
      state: "removed",
    });
  });

  it("still names a paused fixed account and keeps it ready, though the menu no longer offers it", () => {
    const paused = { ...claudeB, enabled: false };
    const row = projectAccountRow([claudeA, paused], [], "proj-p", "acct_b");
    expect(row?.fixed).toMatchObject({ key: "acct_b", state: "ready" });
    expect(row?.fixed?.name).toContain("Studio");
    expect(row?.offered.map(({ key }) => key)).toEqual(["acct_a"]);
  });

  it("calls nothing removed before the lists that name the account have arrived", () => {
    const own = projectAccountRow([], [], "proj-p", "acct_b", false);
    expect(own?.fixed).toEqual({
      key: "acct_b",
      name: "the account chosen for this project",
      state: "unknown",
    });
    const there = accountKeyOn("mini", "acct_m");
    expect(projectAccountRow([claudeA], [], "proj-p", there)?.fixed?.state).toBe("unknown");
    expect(projectAccountRow([claudeA], [mini([])], "proj-p", there)?.fixed?.state).toBe("removed");
    const asleep = { ...mini([]), signIns: null };
    expect(projectAccountRow([claudeA], [asleep], "proj-p", there)?.fixed?.state).toBe("unknown");
  });

  it("names a paused account of a computer once that computer has said it", () => {
    const there = accountKeyOn("mini", "acct_m");
    const paused = account("acct_m", "Desk", { enabled: false });
    const row = projectAccountRow([claudeA], [mini([paused])], "proj-p", there);
    expect(row?.fixed).toMatchObject({ key: there, state: "ready" });
    expect(row?.fixed?.name).toContain("Desk");
  });

  it("says the fixed account's own Use on leaves the project out", () => {
    const limited = { ...claudeB, useOn: ["proj-other"] };
    const row = projectAccountRow([claudeA, limited], [], "proj-p", "acct_b");
    expect(row?.fixed).toMatchObject({ key: "acct_b", state: "left-out" });
    expect(row?.offered.map(({ key }) => key)).toEqual(["acct_a"]);
  });
});

describe("the phone's note on a project that fixed an account", () => {
  it("says nothing for a project that fixed none", () => {
    expect(projectAccountNote([claudeA, claudeB], [], "proj-p", undefined)).toBeUndefined();
  });

  it("names the account its work uses, without a warning", () => {
    expect(projectAccountNote([claudeA, claudeB], [], "proj-p", "acct_b")).toEqual({
      text: "Account: only Claude Studio",
      warn: false,
    });
  });

  it("warns that a removed account leaves the work waiting", () => {
    expect(projectAccountNote([claudeA], [], "proj-p", "acct_removed")).toEqual({
      text: "The account chosen for this project was removed, so its work waits. Choose another account.",
      warn: true,
    });
  });

  it("names a paused account without a warning, and says nothing while the lists are not in", () => {
    const paused = { ...claudeB, enabled: false };
    expect(projectAccountNote([claudeA, paused], [], "proj-p", "acct_b")).toEqual({
      text: "Account: only Claude Studio",
      warn: false,
    });
    expect(projectAccountNote([], [], "proj-p", "acct_b", false)).toBeUndefined();
  });

  it("warns that the account's Use on leaves the project out", () => {
    const limited = { ...claudeB, useOn: ["proj-other"] };
    expect(projectAccountNote([claudeA, limited], [], "proj-p", "acct_b")).toEqual({
      text: "Claude Studio's Use on leaves out this project, so its work waits. Add the project to its Use on, or choose another account.",
      warn: true,
    });
  });
});
