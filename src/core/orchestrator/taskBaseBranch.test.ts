import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { onGitHub, openPull } from "../../../tests/helpers/mergeReviewsHarness";
import { FakeForge, insertDirectPrTask, recordPr, setup } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { WorkShape } from "../../shared/routingPolicy";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { baseBranchShape, mergesInOwnBatch, needsBaseBranchChoice } from "./workShape";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Intent: issue #336's two asks on top of the project's working branch. A
// task can name its own base branch, which its pull request is offered onto
// and which keeps it out of the project's batch; and a project can ask for
// that choice before any change starts.

function project(input: { delivery?: "direct-pr" | "queue-pr" | "local-only"; origin?: boolean }) {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const root = scratchDir("infinitary-task-base-");
  const repos = new RepoRegistry(db, join(root, "fleet"));
  seedProject(db, {
    id: "repo-meter",
    name: "meter",
    path: root,
    ...(input.origin === false ? {} : { origin: "https://github.com/acme/meter.git" }),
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
  async function merging(base: string) {
    const forge = new FakeForge();
    if (!forge.change) throw new Error("the fake has a pull request");
    forge.change = { ...forge.change, base };
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos, {
      shape: { kind: "implement", base_branch: "release/2.x" },
    });
    recordPr(tasks, 23);
    const answer = await service.merges.merge("ab12cd34");
    return { answer, sent: forge.calls.filter((call) => call.startsWith("putIn")) };
  }

  it("refuses one whose base was moved off the task's base branch", async () => {
    const { answer, sent } = await merging("main");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("merges into main, not release/2.x");
    expect(sent).toEqual([]);
  });

  it("merges one on the task's base branch", async () => {
    const { answer, sent } = await merging("release/2.x");
    expect(answer.ok).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

describe("a named merge review of the task's own pull request", () => {
  async function reviewed(base: string) {
    const at = await onGitHub({ base_branch: "release/2.x" });
    at.host.pull = openPull({ base });
    const review = await at.prepare();
    const answer = await at.service.reviews.mergeReview(at.task.id, review.id);
    return { answer, sent: at.forge.calls.filter((call) => call.startsWith("putIn")) };
  }

  it("refuses a review that reads the pull request on another base", async () => {
    const { answer, sent } = await reviewed("main");
    expect(answer.ok).toBe(false);
    expect(answer.text).toContain("merges into main, not release/2.x");
    expect(sent).toEqual([]);
  });

  it("merges a review that reads it on the task's base branch", async () => {
    const { answer, sent } = await reviewed("release/2.x");
    expect(answer.ok, answer.text).toBe(true);
    expect(sent).toHaveLength(1);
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
  });
});

describe("baseBranchShape", () => {
  const github = { kind: "project", origin: "https://github.com/acme/meter.git" } as const;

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
});
