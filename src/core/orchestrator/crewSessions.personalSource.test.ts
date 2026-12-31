import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ClaudeOpeningResources } from "../claude/claudeOpeningResources";
import { personalResourcesChanged } from "../session/personalResources";
import type { SessionSpec } from "../session/session";

fakeCrewTimersEachTest();

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/**
 * Two of the home's own Claude accounts, A on Home and B on a Claude Code
 * folder, bound as `CrewSessions` binds them (docs/personal-resources.md,
 * "A folder for an account"): each conversation reads the source of its own
 * account at each read, and a switch from B to A opens a conversation that
 * reads Home's set.
 */
describe("a crewmate's conversation and its account's personal source", () => {
  async function twoAccounts() {
    const home = scratchDir("infinitary-crew-source-home-");
    put(join(home, ".claude", "CLAUDE.md"), "Home memory.");
    const folder = join(home, ".claude-work");
    put(join(folder, "CLAUDE.md"), "Ops rules.");
    const saved: Record<string, string | undefined> = { "acct-b": folder };
    let next = "acct-a";
    const model = { provider: "anthropic-claude", id: "claude-sonnet-5-5" };
    const first = fakeCrewmate({ model });
    const h = setup(first, {
      alsoServes: ["claude"],
      routedModel: model,
      bind: async (accountId) => ({ backend: "claude", accountId: accountId ?? "acct-a" }),
      personal: {
        enabled: () => true,
        version: () => ({ version: "a".repeat(64), since: 1, files: 1 }),
      },
      personalSourceOf: (accountId) => saved[accountId],
      accounts: {
        selectForSpawn: () => {
          return next;
        },
        reselectForResume: () => ({ accountId: next, changed: true }),
        labelOf: (accountId) => accountId,
      },
    });
    const start = async (title: string, account: string) => {
      next = account;
      const { taskId } = await h.supervisor.intake.commission({
        title,
        intent: intentOf(`do ${title}`),
      });
      await tick();
      return taskId;
    };
    const opened = (spec: SessionSpec | undefined) =>
      new ClaudeOpeningResources({ ...(spec as SessionSpec), personalRoot: home }, {}, () => {});
    return {
      h,
      first,
      choose: (account: string) => {
        next = account;
      },
      saved,
      start,
      opened,
      folder,
      home,
    };
  }

  it("gives each conversation the source of the account it is bound to, read at each use", async () => {
    const { h, saved, start, folder } = await twoAccounts();
    await start("a", "acct-a");
    await start("b", "acct-b");
    const [specA, specB] = h.sessionSpecs;
    expect(specA?.personalSource?.()).toBeUndefined();
    expect(specB?.personalSource?.()).toBe(folder);
    saved["acct-b"] = undefined;
    expect(specB?.personalSource?.()).toBeUndefined();
  });

  it("renews a conversation whose account's saved source changed, and not one on Home", async () => {
    const { h, saved, start, opened, home } = await twoAccounts();
    await start("a", "acct-a");
    await start("b", "acct-b");
    const [specA, specB] = h.sessionSpecs;
    const a = opened(specA);
    const b = opened(specB);
    await a.read(() => "s1");
    await b.read(() => "s1");
    expect(b.personalDigests?.instructions).not.toBe(a.personalDigests?.instructions);

    const other = join(home, ".claude-other");
    put(join(other, "CLAUDE.md"), "Ops rules.");
    saved["acct-b"] = other;
    // The same text in another folder is still another source.
    expect(personalResourcesChanged(b.personalDigests, await b.currentPersonal())).toBe(true);
    expect(personalResourcesChanged(a.personalDigests, await a.currentPersonal())).toBe(false);
  });

  it("opens the conversation of an account switched from B to A on Home's set", async () => {
    const { h, first, choose, start, opened } = await twoAccounts();
    const taskId = await start("b", "acct-b");
    const before = opened(h.sessionSpecs[0]);
    expect((await before.read(() => "s1"))?.personalInstructions).toContain("Ops rules.");

    first.emit({ type: "turn_end", taskId });
    first.finishPrompt();
    await tick();
    expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
    choose("acct-a");
    await h.supervisor.sessions.resumeTask(taskId, "lane-resume");
    await tick();
    const spec = h.sessionSpecs.at(-1);
    expect(h.sessionSpecs).toHaveLength(2);
    expect(spec?.personalSource?.()).toBeUndefined();
    const after = opened(spec);
    const served = (await after.read(() => "s2"))?.personalInstructions ?? "";
    expect(served).toContain("Home memory.");
    expect(served).not.toContain("Ops rules.");
  });
});
