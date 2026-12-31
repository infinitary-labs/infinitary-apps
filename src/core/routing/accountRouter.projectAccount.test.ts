import type { QuotaSnapshotView } from "@shared/quota";
import { describe, expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { DecisionStore } from "../storage/decisionStore";
import { type AccountPool, AccountSelector } from "./accountRouter";

/**
 * The captain's ask that a project fix one account (`project-account.md`):
 * with three accounts all on All projects, a project fixed to Claude B picks
 * only Claude B, whatever room the others have, and every other project, and
 * work tied to none, picks among all three as before.
 */

const CODEX = "openai-codex";
const CLAUDE = "anthropic-claude";

type Fake = {
  id: string;
  providerId: string;
  percent: number;
  withheld?: string;
  /** False for an account the person paused. */
  enabled?: boolean;
  /** False for an account whose sign-in ended. */
  connected?: boolean;
  /** The account's Keep going on credits switch. */
  keepGoing?: boolean;
};

const ACCOUNTS: Fake[] = [
  { id: "codex", providerId: CODEX, percent: 90 },
  { id: "claude-a", providerId: CLAUDE, percent: 95 },
  { id: "claude-b", providerId: CLAUDE, percent: 40 },
];

const PROJECTS: Record<string, string> = {
  "task-p": "project-p",
  "task-q": "project-q",
};

function setup(
  options: {
    accounts?: Fake[];
    useOn?: Record<string, readonly string[] | undefined>;
    fixed?: string | undefined;
  } = {},
) {
  const accounts = options.accounts ?? ACCOUNTS;
  const pool: AccountPool = {
    list: (providerId) =>
      accounts
        .filter((account) => providerId === undefined || account.providerId === providerId)
        .map((account) => ({
          id: account.id,
          providerId: account.providerId,
          label: account.id,
          enabled: account.enabled !== false,
        })),
    pinnedAccount: () => undefined,
    connectedSync: (id) => accounts.find((account) => account.id === id)?.connected !== false,
    withheldReason: (id) => accounts.find((account) => account.id === id)?.withheld,
    markSelected: () => {},
    limitedToSync: (id) => options.useOn?.[id],
  };
  const quota: QuotaSnapshotView = {
    generatedAt: "2026-08-17T12:00:00Z",
    fetchedAt: Date.parse("2026-08-17T12:00:00Z"),
    providers: accounts.map((account) => ({
      provider: account.providerId === CODEX ? "codex" : "claude",
      label: account.id,
      accountId: account.id,
      accountLabel: account.id,
      status: "ok" as const,
      stale: false,
      ...(account.keepGoing ? { keepGoingOnCredits: true } : {}),
      windows: [{ id: "weekly", label: "weekly", percentRemaining: account.percent }],
    })),
  };
  const db = openInMemoryDatabase();
  const selector = new AccountSelector({
    pool,
    quota: { latest: () => quota },
    flagshipAccountId: () => null,
    decisions: new DecisionStore(db),
    projectOf: (taskId) => PROJECTS[taskId] ?? null,
    projectAccount: (project) => (project === "project-p" ? options.fixed : undefined),
  });
  return { selector, db };
}

describe("a project that fixes one account", () => {
  it("picks only that account, whatever room the others have, and leaves every other project as it was", async () => {
    const { selector } = setup({ fixed: "claude-b" });
    expect(await selector.selectForSpawn("task-p", CLAUDE)).toBe("claude-b");
    // Another provider's account never works on the project.
    expect(await selector.selectForSpawn("task-p", CODEX)).toBeUndefined();
    // A project with none fixed, and work with no project, read all three as today.
    expect(await selector.selectForSpawn("task-q", CLAUDE)).toBe("claude-a");
    expect(await selector.selectForSpawn("task-q", CODEX)).toBe("codex");
    expect(await selector.selectForSpawn("task-none", CLAUDE)).toBe("claude-a");
    expect(selector.allows("codex", "project-p")).toBe(false);
    expect(selector.allows("claude-a", "project-p")).toBe(false);
    expect(selector.allows("claude-b", "project-p")).toBe(true);
    expect(selector.allows("claude-a", "project-q")).toBe(true);
    expect(selector.allows("codex", null)).toBe(true);
  });

  it("says in its record that the other accounts were left out for the fixed one", async () => {
    const { selector, db } = setup({ fixed: "claude-b" });
    await selector.selectForSpawn("task-p", CLAUDE);
    const row = db
      .prepare("SELECT reasons_json FROM account_decisions WHERE task_id = ?")
      .get("task-p") as { reasons_json: string };
    expect(JSON.parse(row.reasons_json)).toContain(
      "skipped claude-a: this project uses only claude-b",
    );
  });

  it("waits when its account is paused, signed out or spent, and never moves to another", async () => {
    for (const trouble of [
      { withheld: "paused" },
      { enabled: false },
      { connected: false },
      { percent: 0 },
    ] as const) {
      const accounts = ACCOUNTS.map((account) =>
        account.id === "claude-b" ? { ...account, ...trouble } : account,
      );
      const { selector } = setup({ accounts, fixed: "claude-b" });
      expect(await selector.selectForSpawn("task-p", CLAUDE)).toBeUndefined();
      // The project that fixed none still has Claude A.
      expect(await selector.selectForSpawn("task-q", CLAUDE)).toBe("claude-a");
    }
  });

  it("names the fixed account in its record while it waits and works on it again once it is back", async () => {
    const row = (db: ReturnType<typeof setup>["db"]) =>
      JSON.parse(
        (
          db
            .prepare("SELECT reasons_json FROM account_decisions WHERE task_id = ?")
            .get("task-p") as { reasons_json: string }
        ).reasons_json,
      ) as string[];
    for (const [trouble, said] of [
      [{ connected: false }, "skipped claude-b: needs sign in"],
      [{ percent: 0 }, "claude-b"],
    ] as const) {
      const down = ACCOUNTS.map((account) =>
        account.id === "claude-b" ? { ...account, ...trouble } : account,
      );
      const waiting = setup({ accounts: down, fixed: "claude-b" });
      expect(await waiting.selector.selectForSpawn("task-p", CLAUDE)).toBeUndefined();
      expect(row(waiting.db).join("\n")).toContain(said);
      // The sign-in is back, or the quota reset: the same project works on Claude B again.
      const back = setup({ fixed: "claude-b" });
      expect(await back.selector.selectForSpawn("task-p", CLAUDE)).toBe("claude-b");
    }
  });

  it("keeps a spent fixed account's work on its credits only while Keep going is on", async () => {
    const spent = (keepGoing: boolean) =>
      ACCOUNTS.map((account) =>
        account.id === "claude-b" ? { ...account, percent: 0, keepGoing } : account,
      );
    expect(
      await setup({ accounts: spent(true), fixed: "claude-b" }).selector.selectForSpawn(
        "task-p",
        CLAUDE,
      ),
    ).toBe("claude-b");
    const off = setup({ accounts: spent(false), fixed: "claude-b" }).selector;
    expect(await off.selectForSpawn("task-p", CLAUDE)).toBeUndefined();
    expect(await off.selectForSpawn("task-q", CLAUDE)).toBe("claude-a");
  });

  it("finds nobody to run out onto, where an unfixed project moves to another account", () => {
    const accounts = ACCOUNTS.map((account) =>
      account.id === "claude-b" ? { ...account, percent: 0 } : account,
    );
    const { selector } = setup({ accounts, fixed: "claude-b" });
    expect(selector.runOutTarget(CLAUDE, "claude-b", undefined, "project-p")).toBeUndefined();
    expect(selector.runOutTarget(CLAUDE, "claude-b", undefined, "project-q")).toBe("claude-a");
  });

  it("does not resume a conversation bound to another account, and binds none when the fixed one waits", async () => {
    const { selector } = setup({ fixed: "claude-b" });
    expect(selector.allows("claude-a", selector.projectOf("task-p"))).toBe(false);
    const withheld = setup({
      accounts: ACCOUNTS.map((account) =>
        account.id === "claude-b" ? { ...account, withheld: "paused" } : account,
      ),
      fixed: "claude-b",
    }).selector;
    const resumed = await withheld.reselectForResume("task-p", "claude-a");
    expect(resumed.accountId).toBeUndefined();
  });

  it("serves nothing while its account's Use on leaves the project out", async () => {
    const { selector } = setup({ fixed: "claude-b", useOn: { "claude-b": ["project-q"] } });
    expect(await selector.selectForSpawn("task-p", CLAUDE)).toBeUndefined();
    expect(selector.allows("claude-b", "project-p")).toBe(false);
    expect(selector.allows("claude-b", "project-q")).toBe(true);
  });

  it("serves nothing once its account is removed, though others are on All projects", async () => {
    const { selector } = setup({ fixed: "claude-gone" });
    for (const provider of [CLAUDE, CODEX])
      expect(await selector.selectForSpawn("task-p", provider)).toBeUndefined();
  });
});
