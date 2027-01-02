import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { mergeApproval } from "../../../tests/helpers/mergeApproval";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { appPathsFor } from "../paths";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "../workspace/git";
import { seedProject } from "../workspace/seedProject";
import { WorkspaceService } from "../workspace/workspaceService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 20_000 });

type Machines = {
  bringBranchHome: (taskId: string) => Promise<string | undefined>;
  revision?: (computer: string, taskId: string, head?: string) => Promise<unknown>;
};

/** A project with two tasks' changes, each offered on its own card. */
async function twoChanges(options: { deviceId?: string; machines?: Machines } = {}) {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-reads-")));
  const repo = await workspace.ensureDefaultRepo();
  const base = await git(repo, ["rev-parse", "HEAD"]);
  const change = async (dir: string, branch: string, file: string, text: string) => {
    await git(dir, ["switch", "--quiet", "-c", branch, base]);
    writeFileSync(join(dir, file), text);
    await git(dir, ["add", "--all"]);
    await git(dir, ["commit", "--quiet", "-m", `feat: add ${file}`]);
    return git(dir, ["rev-parse", "HEAD"]);
  };
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  seedProject(db, { id: "meter", name: "meter", path: repo, delivery: "queue-pr" });
  const seed = (id: string, branch: string, head: string, added: number, deviceId?: string) => {
    const worktreeDir = join(scratchDir("infinitary-change-reads-copy-"), id);
    mkdirSync(worktreeDir);
    seedTask(tasks, {
      id,
      title: `Add ${id}`,
      status: "idle",
      repoId: "meter",
      repoDir: repo,
      branch,
      worktreeDir,
      ...(deviceId ? { deviceId } : {}),
    });
    offer(id, head, added);
  };
  const offer = (id: string, head: string, added: number) =>
    seedDelivery(tasks, id, {
      mode: "queue-pr",
      headSha: head,
      changeLines: { head, base, added, deleted: 0, at: 1 },
    });
  const cards = new Map<string, Card>();
  const cardOf = (taskId: string, body = "<p>Ready</p>") =>
    cards.set(`card-${taskId}`, {
      id: `card-${taskId}`,
      taskId,
      author: "crewmate",
      title: taskId,
      body,
      actions: [],
    } as unknown as Card);
  const clock = { at: 1 };
  const facts = new SettleFacts(
    {
      tasks,
      workspace,
      repos: { get: (id: string) => (id === "meter" ? { id, name: id, path: repo } : undefined) },
      cardStore: { get: (id: string) => cards.get(id), ending: () => undefined },
      machines: options.machines && { nameOf: () => "the studio computer", ...options.machines },
    } as unknown as CrewSupervisorOptions,
    { now: () => clock.at, taskDelivery: () => "queue-pr", reviewOpen: () => false },
  );
  return {
    repo,
    base,
    workspace,
    tasks,
    change,
    seed,
    offer,
    cardOf,
    clock,
    facts,
    reads: facts.changes,
  };
}

it("opens a card's own change, whatever its body names, and refuses every other version and file", async () => {
  const { repo, change, seed, cardOf, reads } = await twoChanges();
  const totals = await change(repo, "inf/totals", "totals.csv", "month,total\nMay,47\n");
  const secret = await change(repo, "inf/plans", "plans.csv", "month,plan\n");
  seed("totals", "inf/totals", totals, 2);
  seed("plans", "inf/plans", secret, 1);
  cardOf("totals", `<p data-inf-change="${secret}">See ${secret}, task plans, ../plans.csv</p>`);
  cardOf("plans");

  const own = { totals: [totals, "totals.csv"], plans: [secret, "plans.csv"] } as const;
  for (const [id, [head, path]] of Object.entries(own)) {
    const files = await reads.files(`card-${id}`);
    expect(files).toMatchObject({ state: "ready", version: head, files: [{ path }] });
    for (const [other] of Object.values(own)) {
      if (other === head) {
        expect(await reads.lines(`card-${id}`, other, 0, 0)).toMatchObject({ state: "ready" });
        continue;
      }
      await expect(reads.files(`card-${id}`, other)).rejects.toThrow("no such version");
      await expect(reads.lines(`card-${id}`, other, 0, 0)).rejects.toThrow("no such version");
    }
    await expect(reads.lines(`card-${id}`, head, 1, 0)).rejects.toThrow("no such file");
  }
  await expect(reads.files("card-nobody")).rejects.toThrow("no change");
  expect(await reads.lines("card-totals", totals, 0, 0)).toEqual({
    state: "ready",
    hunks: [
      {
        before: 0,
        after: 1,
        lines: [
          { kind: "added", text: "month,total" },
          { kind: "added", text: "May,47" },
        ],
      },
    ],
    next: null,
  });
});

it("stays on the version it opened and names the one the card offers now", async () => {
  const { repo, change, seed, offer, cardOf, reads, tasks } = await twoChanges();
  const first = await change(repo, "inf/totals", "totals.csv", "May,47\n");
  seed("totals", "inf/totals", first, 1);
  cardOf("totals");
  // The record keeps each version a card offered.
  seedDelivery(tasks, "totals", {
    completionOffers: [{ cardId: "card-totals", offerId: "one", headSha: first }] as never,
  });
  const second = await change(repo, "inf/totals-again", "june.csv", "June,51\nJuly,2\n");
  offer("totals", second, 2);

  expect(await reads.files("card-totals", first)).toMatchObject({
    state: "ready",
    version: first,
    newer: second,
    files: [{ path: "totals.csv" }],
  });
  const now = await reads.files("card-totals");
  expect(now).toMatchObject({ version: second, files: [{ path: "june.csv" }] });
  expect(now).not.toHaveProperty("newer");
});

it("brings another computer's version home once, past a failed try, so it opens when that computer is gone", async () => {
  let reachable = false;
  const away = scratchDir("infinitary-change-reads-away-");
  const bring = vi.fn(async () => {
    if (!reachable) throw new Error("out of reach");
    await git(repo, ["fetch", "--quiet", away, "+refs/heads/*:refs/remotes/away/*"]);
    return repo;
  });
  const { repo, change, seed, offer, cardOf, clock, reads } = await twoChanges({
    machines: { bringBranchHome: bring },
  });
  await git(away, ["clone", "--quiet", repo, "."]);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
  ] as const)
    await git(away, ["config", key, value]);
  const first = await change(away, "inf/totals", "totals.csv", "May,47\n");
  seed("totals", "inf/totals", first, 1, "studio");
  cardOf("totals");

  // The count is read again every minute, from now until well after the version came home.
  const recount = async (minutes: number) => {
    for (let minute = 0; minute < minutes; minute += 1) {
      await reads.bringHomeOnce("totals");
      clock.at += 60_000;
    }
    return bring.mock.calls.length;
  };
  expect(await recount(1)).toBe(1);
  reachable = true;
  expect(await recount(1)).toBe(2);
  expect(await recount(90)).toBe(2);

  reachable = false;
  rmSync(away, { recursive: true });
  expect(await reads.files("card-totals")).toMatchObject({
    state: "ready",
    version: first,
    files: [{ path: "totals.csv", added: 1 }],
  });
  expect(bring.mock.calls).toHaveLength(2);

  // A version that never comes home is asked for ten times, and names the computer that alone has it.
  offer("totals", "9".repeat(40), 1);
  expect(await recount(24 * 60)).toBe(12);
  expect(await reads.files("card-totals")).toEqual({
    state: "unavailable",
    computer: "the studio computer",
  });
});

it("counts a newer version while the last one is still on its way here, then brings that one too", async () => {
  const fetches: (() => void)[] = [];
  const base = "b".repeat(40);
  const { seed, tasks, facts } = await twoChanges({
    machines: {
      bringBranchHome: () => new Promise((resolve) => fetches.push(() => resolve(undefined))),
      revision: async (_computer, _task, headSha) => ({
        headSha,
        changedFiles: ["totals.csv"],
        changeLines: { base, added: headSha === "2".repeat(40) ? 2 : 1, deleted: 0 },
      }),
    },
  });
  seed("totals", "inf/totals", "0".repeat(40), 9, "studio");
  const counted = () => tasks.get("totals")?.delivery?.changeLines;
  const first = "1".repeat(40);
  seedDelivery(tasks, "totals", { headSha: first });
  facts.strip("totals");
  await expect.poll(() => fetches.length).toBe(1);
  expect(counted()).toMatchObject({ head: first, added: 1 });

  const second = "2".repeat(40);
  seedDelivery(tasks, "totals", { headSha: second });
  // Drawn once: no later draw asks for the count again.
  facts.strip("totals");
  await expect.poll(counted).toMatchObject({ head: second, added: 2 });
  expect(fetches).toHaveLength(1);

  fetches[0]?.();
  await expect.poll(() => fetches.length).toBe(2);
  fetches[1]?.();
});

it("fetches a pushed version this home lacks from where the project lives", async () => {
  const { repo, change, seed, cardOf, reads } = await twoChanges();
  const host = scratchDir("infinitary-change-reads-host-");
  await git(host, ["clone", "--quiet", "--bare", repo, "."]);
  const other = scratchDir("infinitary-change-reads-other-");
  await git(other, ["clone", "--quiet", host, "."]);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
  ] as const)
    await git(other, ["config", key, value]);
  const head = await change(other, "inf/totals", "totals.csv", "May,47\n");
  await git(other, ["push", "--quiet", "origin", "inf/totals"]);
  await git(repo, ["remote", "add", "origin", host]);
  const before = await git(repo, ["for-each-ref"]);
  seed("totals", "inf/totals", head, 1);
  cardOf("totals");

  expect(await reads.files("card-totals")).toMatchObject({
    state: "ready",
    files: [{ path: "totals.csv" }],
  });
  // It only reads: no branch here moved and none was made.
  expect(await git(repo, ["for-each-ref"])).toBe(before);
});

it("adds up to the count the card shows, on another task's approved change and on a batch", async () => {
  const { repo, workspace, tasks, seed, cardOf, facts, reads } = await twoChanges();
  const commit = async (file: string, lines: number) => {
    writeFileSync(join(repo, file), "month,total\n".repeat(lines));
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "--quiet", "-m", `feat: write ${file}`]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  await git(repo, ["switch", "--quiet", "-c", "inf/exports"]);
  const under = await commit("exports.csv", 400);
  await git(repo, ["switch", "--quiet", "-c", "inf/totals"]);
  const head = await commit("totals.csv", 7);
  seed("exports", "inf/exports", under, 400);
  seed("totals", "inf/totals", head, 0);
  seedDelivery(tasks, "totals", { changeLines: undefined });
  const approval = mergeApproval("meter", [under]);
  seedDelivery(tasks, "exports", { mergeAuthorization: approval });
  cardOf("totals");
  const shown = () => {
    facts.strip("totals");
    return tasks.get("totals")?.delivery?.changeLines?.added;
  };
  const sum = async () => {
    const answer = await reads.files("card-totals");
    return answer.state === "ready"
      ? answer.files.reduce((total, file) => total + file.added - file.deleted, 0)
      : answer;
  };

  await expect.poll(shown).toBe(7);
  expect(await sum()).toBe(7);
  // With the approval withdrawn the merge would carry the other change too, so the count does.
  seedDelivery(tasks, "exports", { mergeAuthorization: { ...approval, status: "revoked" } });
  await expect.poll(shown).toBe(407);
  expect(await sum()).toBe(407);

  // On a batch's version the count starts there, so the files do.
  const counted = await workspace.changeLines(repo, head, undefined, undefined, [under]);
  expect(counted).toMatchObject({ base: under, added: 7 });
  seedDelivery(tasks, "totals", { changeLines: { head, ...counted, at: 1 } as never });
  expect(await sum()).toBe(7);
  // A base no folder here holds is found again, and only an answer that matches the count opens.
  seedDelivery(tasks, "totals", {
    changeLines: { head, base: "8".repeat(40), added: 407, deleted: 0, at: 1 },
  });
  expect(await sum()).toBe(407);
  seedDelivery(tasks, "totals", {
    changeLines: { head, base: "8".repeat(40), added: 12, deleted: 0, at: 1 },
  });
  expect(await sum()).toEqual({ state: "unavailable" });
});
