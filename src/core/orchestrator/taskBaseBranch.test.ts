import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  completionBody,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  METER_RISK,
  SETTLE_MERGE,
  setup as setupCrew,
  tick,
} from "../../../tests/helpers/crewHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { onGitHub, openPull } from "../../../tests/helpers/mergeReviewsHarness";
import { FakeForge, insertDirectPrTask, recordPr, setup } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { WorkShape } from "../../shared/routingPolicy";
import { changeWorkingBranch } from "../../shared/workingBranch";
import type { Batches } from "../batches/batches";
import type { ForgePull } from "../forge";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { createChangeDelivery } from "./changeDelivery";
import type { ChangePresentations } from "./changePresentations";
import type { MergeGuard } from "./mergeOutcome";
import { baseBranchShape, mergesInOwnBatch, needsBaseBranchChoice } from "./workShape";

fakeCrewTimersEachTest();

// Intent: issue #336's two asks on top of the project's working branch. A
// task can name its own base branch, which its pull request is offered onto
// and which keeps it out of the project's batch; and a project can ask for
// that choice before any change starts.

function project(input: {
  delivery?: "direct-pr" | "queue-pr" | "local-only";
  origin?: boolean | string;
}) {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const root = scratchDir("infinitary-task-base-");
  const repos = new RepoRegistry(db, join(root, "fleet"));
  seedProject(db, {
    id: "repo-meter",
    name: "meter",
    path: root,
    ...(input.origin === false
      ? {}
      : {
          origin:
            typeof input.origin === "string" ? input.origin : "https://github.com/acme/meter.git",
        }),
    delivery: input.delivery ?? "direct-pr",
  });
  const file = (
    id: string,
    shape?: Partial<WorkShape>,
    status: "queued" | "running" = "queued",
  ) => {
    seedTask(tasks, {
      id,
      title: "Ship it",
      prompt: "work",
      repoId: "repo-meter",
      repoDir: root,
      worktreeDir: status === "queued" ? "" : root,
      branch: `fm/task-${id}`,
      sessionFile: null,
      accountId: null,
      status,
      createdAt: 1,
      ...(shape ? { shape: { kind: "implement", ...shape } } : {}),
    });
    const record = tasks.get(id);
    if (!record) throw new Error("the task is seeded");
    return record;
  };
  return { tasks, repos, file };
}

describe("a pull request offered onto the task's own base branch", () => {
  async function opened(shape: Partial<WorkShape>, base?: string) {
    const forge = new FakeForge();
    forge.change = null;
    forge.defaultBranch = async () => {
      throw new Error("the host default was read");
    };
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos, { shape: { kind: "implement", ...shape } });
    const record = tasks.get("ab12cd34");
    if (!record?.repoId) throw new Error("the task has no project");
    repos.configure(record.repoId, { workingBranch: "staging" });
    const answer = await service.publication.open("ab12cd34", {
      title: "fix: ship it",
      body: "w",
      ...(base ? { base } : {}),
    });
    return { answer, bases: forge.bases };
  }

  it("offers onto the task's base branch in place of the working branch", async () => {
    const { answer, bases } = await opened({ base_branch: "release/2.x" });
    expect(answer).toContain("Opened pull request #42");
    expect(bases).toEqual(["release/2.x"]);
  });

  it("refuses another base for the task's own pull request and opens nothing", async () => {
    const { answer, bases } = await opened({ base_branch: "release/2.x" }, "main");
    expect(answer).toContain("goes onto release/2.x, the base branch the task names, not main");
    expect(bases).toEqual([]);
  });

  it("offers onto the working branch when the captain chose the project's own", async () => {
    const { bases } = await opened({ use_default_base: true });
    expect(bases).toEqual(["staging"]);
  });
});

describe("a merge of the task's own pull request", () => {
  /** `base` is what the first read names; `later` what the host's next read of it names. */
  async function merging(base: string, later = base) {
    const forge = new FakeForge();
    if (!forge.change) throw new Error("the fake has a pull request");
    forge.change = { ...forge.change, base };
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos, {
      shape: { kind: "implement", base_branch: "release/2.x" },
    });
    const branch = tasks.get("ab12cd34")?.branch ?? "";
    Object.assign(forge, {
      pull: async (number: number): Promise<ForgePull> =>
        openPull({ number, branch, base: later, headSha: forge.change?.headSha ?? "" }),
    });
    recordPr(tasks, 23);
    const checked = await service.checks.run("ab12cd34", "crewmate");
    const answer = await service.merges.merge("ab12cd34");
    return {
      checked: checked.text,
      answer,
      sent: forge.calls.filter((call) => call.startsWith("putIn")),
    };
  }

  it("refuses one whose base was moved off the task's base branch", async () => {
    const { checked, answer, sent } = await merging("main");
    expect(checked).toContain("Not ready to merge: #23 merges into main, not release/2.x");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("merges into main, not release/2.x");
    expect(sent).toEqual([]);
  });

  it("refuses one the host moved to another base after the first read, at the same version", async () => {
    const { checked, answer, sent } = await merging("release/2.x", "main");
    expect(checked).toContain("Not ready to merge: #23 merges into main, not release/2.x");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("merges into main, not release/2.x");
    expect(sent).toEqual([]);
  });

  it("merges one on the task's base branch", async () => {
    const { checked, answer, sent } = await merging("release/2.x");
    expect(checked).not.toContain("Not ready to merge");
    expect(answer.ok, answer.text).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

describe("a named merge review of the task's own pull request", () => {
  it("refuses to prepare a review of it on another base, and stores none", async () => {
    const at = await onGitHub({ base_branch: "release/2.x" });
    at.host.pull = openPull({ base: "main" });
    const answer = await at.service.checkTool.checkForCrew(at.task.id, { pull: 23 });
    expect(answer).toContain(
      "Merge review refused: #23 merges into main, not release/2.x, the base branch this task names.",
    );
    expect(at.reviews()).toEqual([]);
  });

  async function reviewedThenMoved(move: "pull" | "change") {
    const at = await onGitHub({ base_branch: "release/2.x" });
    at.host.pull = openPull({ base: "release/2.x" });
    if (at.forge.change) at.forge.change = { ...at.forge.change, base: "release/2.x" };
    const review = await at.prepare();
    // The same version, moved to another base on the host after the review read it.
    if (move === "pull") at.host.pull = openPull({ base: "main" });
    else if (at.forge.change) at.forge.change = { ...at.forge.change, base: "main" };
    const answer = await at.service.reviews.mergeReview(at.task.id, review.id);
    return { answer, sent: at.forge.calls.filter((call) => call.startsWith("putIn")) };
  }

  it("refuses a review whose pull request the host reads on another base before the send", async () => {
    const { answer, sent } = await reviewedThenMoved("pull");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("not the one that was reviewed");
    expect(sent).toEqual([]);
  });

  it("refuses one whose last read before the send names another base than the first", async () => {
    const { answer, sent } = await reviewedThenMoved("change");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("merges into main, not release/2.x");
    expect(sent).toEqual([]);
  });

  it("merges a review that reads it on the task's base branch", async () => {
    const at = await onGitHub({ base_branch: "release/2.x" });
    at.host.pull = openPull({ base: "release/2.x" });
    const review = await at.prepare();
    const answer = await at.service.reviews.mergeReview(at.task.id, review.id);
    expect(answer.ok, answer.text).toBe(true);
    expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toHaveLength(1);
  });
});

describe("a task with its own base branch and the project's batch", () => {
  it("keeps a task offered onto another branch out of the batch", () => {
    const { repos, file } = project({ delivery: "queue-pr" });
    repos.configure("repo-meter", { workingBranch: "staging" });
    const repo = repos.get("repo-meter");
    expect(mergesInOwnBatch(file("own", { base_branch: "release" }), repo)).toBe(false);
    expect(mergesInOwnBatch(file("same", { base_branch: "staging" }), repo)).toBe(true);
    expect(mergesInOwnBatch(file("plain"), repo)).toBe(true);
    // A contributor's pull request the task reviews is not the task's branch: the project's batch decides.
    expect(mergesInOwnBatch(file("outside", { base_branch: "release" }), repo, "outside")).toBe(
      true,
    );
  });

  it("measures only the task's own branch from its base, and another branch from the project's", () => {
    const record = { branch: "fm/task-own", shape: { base_branch: "release/2.x" } };
    expect(changeWorkingBranch(record, "fm/task-own", "staging")).toBe("release/2.x");
    expect(changeWorkingBranch(record, "stacked/part", "staging")).toBe("staging");
  });

  it("refuses real batch admission after a kept-approval retarget while keeping on-base PRs and pushed branches eligible", async () => {
    const { tasks, repos, file } = project({ delivery: "queue-pr" });
    repos.configure("repo-meter", { workingBranch: "staging" });
    const head = "a".repeat(40);
    const prTask = file("batchpr1", { base_branch: "staging" }, "running");
    const prBranch = prTask.branch ?? "fm/task-batchpr1";
    const pushedTask = file("batchbr2", undefined, "running");
    const enqueued: Array<{ repoId: string; entry: Parameters<Batches["enqueue"]>[1] }> = [];
    const batches = {
      standing: () => undefined,
      status: () => undefined,
      sentBack: () => [],
      enqueue: vi.fn(async (repoId: string, entry: Parameters<Batches["enqueue"]>[1]) => {
        enqueued.push({ repoId, entry });
      }),
    } as unknown as Batches;

    let readIndex = 0;
    let bases: Array<string | undefined> = ["main"];
    let activeNumber: number | undefined = 23;
    const forge = new FakeForge();
    forge.defaultBranch = async () => "main";
    forge.changeFor = async (branch: string) => {
      const base = bases[Math.min(readIndex, bases.length - 1)];
      readIndex += 1;
      return {
        ...(activeNumber === undefined ? {} : { number: activeNumber }),
        url:
          activeNumber === undefined ? null : `https://github.com/acme/meter/pull/${activeNumber}`,
        branch,
        headSha: head,
        title: "fix: keep batch destination",
        body: "Story body.",
        ...(base === undefined ? {} : { base }),
      };
    };
    Object.assign(forge, {
      pull: async (number: number): Promise<ForgePull> => {
        const base = bases[Math.min(Math.max(readIndex - 1, 0), bases.length - 1)] ?? "staging";
        return openPull({ number, branch: prBranch, base, headSha: head });
      },
    });
    const presentations = {
      startingCommitsFrom: () => {},
      assertPublished: async (_taskId: string, change: { base?: string; body?: string }) => ({
        ...change,
        squashMessage: change.body ?? "",
      }),
      batchCommit: () => ({ title: "fix: pushed batch branch", body: "Pushed branch body." }),
    } as unknown as ChangePresentations;
    const delivery = createChangeDelivery({
      tasks,
      repos,
      batches: () => batches,
      presentations,
      forgeFor: () => forge,
      validateRange: async () => {},
    });
    const guard: MergeGuard = {
      approval: "appr-batch",
      head,
      prNumber: 23,
      unattended: true,
      approvedAt: 100,
      beforeDispatch: () => undefined,
    };

    // 1. Retargeted to main before checks.run: refused before enqueue, never enqueued as stacked.
    seedDelivery(tasks, prTask.id, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: head,
    });
    const checkRefused = await delivery.merges.merge(prTask.id, guard);
    expect(checkRefused).toMatchObject({ ok: false, stop: "identity" });
    expect(checkRefused.text).toContain("merges into main, not staging");
    expect(enqueued).toEqual([]);

    // 2. On-base (staging) at checks.run, retargeted to main on withPublishedStory's reread: refused.
    seedDelivery(tasks, prTask.id, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: head,
      presentations: [
        {
          branch: prBranch,
          revisions: [],
          receipts: [],
          published: {
            number: 23,
            head,
            revision: 1,
            state: "confirmed",
            region: "story",
            regionHash: "rhash-1",
            contentHash: "hash-1",
          },
        },
      ],
    });
    readIndex = 0;
    bases = ["staging", "main"];
    const storyRefused = await delivery.merges.merge(prTask.id, guard);
    expect(storyRefused).toMatchObject({ ok: false, stop: "identity" });
    expect(storyRefused.text).toContain("merges into main, not staging");
    expect(enqueued).toEqual([]);

    // 3. Positive path: on-base PR targeting staging joins the batch with no stacked base.
    readIndex = 0;
    bases = ["staging", "staging"];
    const onBase = await delivery.merges.merge(prTask.id, guard);
    expect(onBase).toMatchObject({ ok: false, stop: "queue" });
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.entry).toMatchObject({ taskId: prTask.id, number: 23, head });
    expect(enqueued[0]?.entry.base).toBeUndefined();

    // 4. Positive path: an ordinary pushed branch (no PR number) stays batch-eligible.
    activeNumber = undefined;
    readIndex = 0;
    bases = [undefined];
    const pushed = await delivery.merges.merge(pushedTask.id, {
      ...guard,
      prNumber: undefined,
    });
    expect(pushed).toMatchObject({ ok: false, stop: "queue" });
    expect(enqueued).toHaveLength(2);
    expect(enqueued[1]?.entry).toMatchObject({ taskId: pushedTask.id, head });
    expect(enqueued[1]?.entry.number).toBeUndefined();
    expect(enqueued[1]?.entry.base).toBeUndefined();
  });
});

describe("baseBranchShape", () => {
  const github = {
    kind: "project",
    origin: "https://github.com/acme/meter.git",
    host: { kind: "github", name: "github.com" },
  } as const;

  it("keeps a branch name or the project's own choice", () => {
    const repo = { ...github, delivery: "direct-pr" } as const;
    expect(baseBranchShape({ base_branch: " release " }, { repo, startsFromTask: false })).toEqual({
      base_branch: "release",
    });
    expect(baseBranchShape({ use_default_base: true }, { repo, startsFromTask: false })).toEqual({
      use_default_base: true,
    });
    expect(baseBranchShape({}, { repo, startsFromTask: false })).toEqual({});
  });

  it("refuses both choices, a local-only project, branch_from and a non-branch name", () => {
    const repo = { ...github, delivery: "direct-pr" } as const;
    const refused = (value: ReturnType<typeof baseBranchShape>) =>
      "refused" in value ? value.refused : undefined;
    expect(
      refused(
        baseBranchShape(
          { base_branch: "release", use_default_base: true },
          { repo, startsFromTask: false },
        ),
      ),
    ).toMatch(/not both/);
    expect(
      refused(
        baseBranchShape(
          { base_branch: "release" },
          { repo: { ...github, delivery: "local-only" }, startsFromTask: false },
        ),
      ),
    ).toMatch(/pull requests/);
    // A plain Git host takes a pushed branch, never a pull request with a base.
    expect(
      refused(
        baseBranchShape(
          { base_branch: "release" },
          {
            repo: {
              ...github,
              origin: "ssh://git.example.com/meter.git",
              host: { kind: "git", name: "git.example.com" },
              delivery: "direct-pr",
            },
            startsFromTask: false,
          },
        ),
      ),
    ).toMatch(/pull requests/);
    expect(
      refused(baseBranchShape({ base_branch: "release" }, { repo, startsFromTask: true })),
    ).toMatch(/branch_from/);
    expect(
      refused(baseBranchShape({ base_branch: "has space" }, { repo, startsFromTask: false })),
    ).toMatch(/not a branch name/);
  });
});

describe("needsBaseBranchChoice", () => {
  it("holds unstarted change work only while the project asks and nothing was chosen", () => {
    const { repos, file } = project({});
    const asking = repos.configure("repo-meter", { askBaseBranch: true });
    expect(needsBaseBranchChoice(file("plain"), asking)).toBe(true);
    expect(needsBaseBranchChoice(file("own", { base_branch: "release" }), asking)).toBe(false);
    expect(needsBaseBranchChoice(file("chose", { use_default_base: true }), asking)).toBe(false);
    expect(needsBaseBranchChoice(file("plan", { kind: "plan" }), asking)).toBe(false);
    expect(needsBaseBranchChoice(file("running", undefined, "running"), asking)).toBe(false);
    const quiet = repos.configure("repo-meter", { askBaseBranch: false });
    expect(needsBaseBranchChoice(file("quiet"), quiet)).toBe(false);
  });

  it("refuses the setting on a project whose changes are not pull requests", () => {
    const { repos } = project({ delivery: "local-only" });
    expect(() => repos.configure("repo-meter", { askBaseBranch: true })).toThrow(/pull request/);
  });

  it("refuses the setting and holds nothing on a plain Git host, which opens no pull request", () => {
    // A plain Git remote lands a pushed branch where its own setup says, whatever the task names.
    const { repos, file } = project({ origin: "ssh://git.example.com/srv/meter.git" });
    const plain = repos.get("repo-meter");
    expect(plain?.host?.kind).toBe("git");
    expect(() => repos.configure("repo-meter", { askBaseBranch: true })).toThrow(/pull request/);
    expect(needsBaseBranchChoice(file("plain"), { ...plain!, askBaseBranch: true })).toBe(false);
  });

  it("judges the setting against the host an address change in the same patch names", () => {
    const { repos } = project({ origin: "ssh://git.example.com/srv/meter.git" });
    expect(() =>
      repos.checkConfigure("repo-meter", {
        askBaseBranch: true,
        origin: "https://github.com/acme/meter.git",
      }),
    ).not.toThrow();
    const { repos: hosted } = project({});
    expect(() =>
      hosted.checkConfigure("repo-meter", {
        askBaseBranch: true,
        origin: "ssh://git.example.com/srv/meter.git",
      }),
    ).toThrow(/pull request/);
  });
});

// Intent: issue #336 — a green check run (or checks override) must never offer
// a merge card for the task's own pull request while its base moved off the
// chosen branch, without changing the recorded CI result.
describe("the merge card offer gate for an off-base own pull request", () => {
  async function offerSetup(base: string) {
    const forge = new FakeForge();
    if (!forge.change) throw new Error("the fake has a pull request");
    forge.change = { ...forge.change, base };
    const crewmate = fakeCrewmate();
    let delivery: ReturnType<typeof createChangeDelivery> | undefined;
    const h = setupCrew(crewmate, {
      checkCi: (id) => delivery!.checks.readForOffer(id),
    });
    const dir = scratchDir("infinitary-offer-gate-");
    const repo = seedProject(h.db, {
      id: "repo-meter",
      name: "meter",
      path: dir,
      origin: "https://github.com/acme/meter.git",
      delivery: "direct-pr",
      rigor: "quick",
    });
    delivery = createChangeDelivery({
      tasks: h.tasks,
      repos: h.repos,
      forgeFor: () => forge,
      validateRange: async () => {},
    });
    const { taskId, started } = await h.supervisor.intake.commission({
      title: "Fix meter reading",
      intent: intentOf("fix meter reading"),
      repoId: repo.id,
      shape: { base_branch: "release/2.x" },
    });
    await started;
    await tick();
    const branch = h.tasks.get(taskId)?.branch ?? "";
    forge.change = {
      ...forge.change,
      branch,
      base,
      url: "https://github.com/acme/meter/pull/23",
    };
    Object.assign(forge, {
      pull: async (number: number): Promise<ForgePull> =>
        openPull({
          number,
          branch,
          base: forge.change?.base ?? base,
          headSha: forge.change?.headSha ?? "",
        }),
    });
    seedDelivery(h.tasks, taskId, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: forge.change.headSha,
    });
    const emitMerge = async (id: string) =>
      h.specs[0]?.onCard?.({
        id,
        title: "Merge the meter fix",
        body: completionBody("fix meter reading"),
        requiredActions: [],
        risk: { declared: METER_RISK },
        actions: [{ id: "merge", label: "Merge", default: true, effect: SETTLE_MERGE }],
      });
    return { h, forge, delivery, taskId, emitMerge };
  }

  it("refuses a merge card on a green off-base PR even with a checks override, keeping CI green, then publishes back on release/2.x", async () => {
    const { h, forge, delivery, taskId, emitMerge } = await offerSetup("main");
    const read = await delivery.checks.readForOffer(taskId);
    expect(read.overall).toBe("green");
    expect(read.offBase).toContain("merges into main, not release/2.x");

    await expect(emitMerge("merge-off-base")).rejects.toThrow(
      /Card refused: .*merges into main, not release\/2\.x/,
    );
    expect(h.cards()).toEqual([]);
    expect(h.tasks.get(taskId)?.delivery?.ci).toBe("green");

    // A checks override never passes a wrong destination.
    h.tasks.delivery.recordPermissionRecords(taskId, {
      override: {
        words: "captain approved checks override",
        holds: ["checks"],
        until: "version",
        head: forge.change!.headSha,
        prNumber: 23,
        prUrl: "https://github.com/acme/meter/pull/23",
        at: 1,
      },
    });
    await expect(emitMerge("merge-off-base-override")).rejects.toThrow(
      /Card refused: .*merges into main, not release\/2\.x/,
    );
    expect(h.cards()).toEqual([]);
    expect(h.tasks.get(taskId)?.delivery?.ci).toBe("green");

    // Positive path: back on release/2.x, the merge card publishes.
    forge.change = { ...forge.change!, base: "release/2.x" };
    await emitMerge("merge-on-base");
    await tick();
    expect(h.cards().some((card) => card.title === "Merge the meter fix")).toBe(true);

    // Revising that open merge card while the PR moved off-base is also refused.
    forge.change = { ...forge.change!, base: "main" };
    forge.states = ["pending"];
    await expect(emitMerge("merge-on-base")).rejects.toThrow(
      /Card refused: .*merges into main, not release\/2\.x/,
    );
    await h.supervisor.disposeAll();
  });
});
