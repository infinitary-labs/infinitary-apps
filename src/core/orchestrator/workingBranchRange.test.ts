import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup as setupCrew,
  tick,
} from "../../../tests/helpers/crewHarness";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkingCopies } from "../helper/workingCopies";
import {
  type CopyingConversation,
  type WorkingCopyHost,
  workingCopyOrder,
} from "../helper/workingCopyOrders";
import { PlacedCopies } from "../placed/placedCopies";
import { readChangeReading } from "../workspace/changeReading";
import { APP_GIT_EMAIL, APP_GIT_NAME } from "../workspace/git";
import { seedProject } from "../workspace/seedProject";
import { taskChangeReader } from "./reviewCarry";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): real git, the slowest review case ~2.5 s -> 15 s.
vi.setConfig({ testTimeout: 15_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" })
    .toString()
    .trim();

// The captain's working-branch setting: a commit range checked there leaves
// out commits already on that branch.
describe("a range against a working branch", () => {
  it("leaves a teammate's commit on the working branch out of the opened range", async () => {
    const root = scratchDir("infinitary-working-branch-range-");
    const bare = join(root, "origin.git");
    const folder = join(root, "folder");
    execFileSync("git", ["init", "--bare", "--initial-branch=main", bare], { stdio: "pipe" });
    execFileSync("git", ["clone", bare, folder], { stdio: "pipe" });
    git(folder, "config", "user.name", "Test");
    git(folder, "config", "user.email", "test@localhost");
    const commit = (message: string) => {
      git(folder, "commit", "--allow-empty", "-m", message);
      return git(folder, "rev-parse", "HEAD");
    };
    commit("chore: start");
    git(folder, "push", "origin", "HEAD:refs/heads/main");
    git(folder, "checkout", "-b", "staging");
    commit("teammate wrote this");
    git(folder, "push", "origin", "HEAD:refs/heads/staging");
    git(folder, "checkout", "-b", "fm/task-range");
    const head = commit("fix: the work");
    git(folder, "push", "origin", "HEAD:refs/heads/fm/task-range");

    const own = new FakeForge();
    const there = new FakeForge();
    there.change = null;
    there.defaultBranch = async () => {
      throw new Error("the host default was read");
    };
    const { tasks, repos, service } = setup({
      forge: own,
      realRange: true,
      forgeFor: (repo) => (repo?.origin?.includes("elsewhere") ? there : own),
    });
    await insertDirectPrTask(tasks, repos);
    const { repo } = await repos.setup({ kind: "init", name: "elsewhere" });
    repos.configure(repo.id, {
      origin: "https://github.com/octo/elsewhere.git",
      workingBranch: "staging",
    });
    git(repo.path, "remote", "add", "origin", bare);

    const opened = await service.publication.open("ab12cd34", {
      title: "fix: the work",
      body: "why",
      repository: "elsewhere",
      branch: "fm/task-range",
    });
    expect(opened).toContain("Opened");
    expect(opened).not.toContain("teammate wrote this");
    expect(there.bases).toEqual(["staging"]);
    expect(head).toBe(git(folder, "rev-parse", "HEAD"));
  });

  it("keeps a teammate's commit in the range when no working branch is set", async () => {
    const root = scratchDir("infinitary-working-branch-range-empty-");
    const bare = join(root, "origin.git");
    const folder = join(root, "folder");
    execFileSync("git", ["init", "--bare", "--initial-branch=main", bare], { stdio: "pipe" });
    execFileSync("git", ["clone", bare, folder], { stdio: "pipe" });
    git(folder, "config", "user.name", "Test");
    git(folder, "config", "user.email", "test@localhost");
    const commit = (message: string) => {
      git(folder, "commit", "--allow-empty", "-m", message);
      return git(folder, "rev-parse", "HEAD");
    };
    commit("chore: start");
    git(folder, "push", "origin", "HEAD:refs/heads/main");
    git(folder, "checkout", "-b", "staging");
    commit("teammate wrote this");
    git(folder, "push", "origin", "HEAD:refs/heads/staging");
    git(folder, "checkout", "-b", "fm/task-range");
    commit("fix: the work");
    git(folder, "push", "origin", "HEAD:refs/heads/fm/task-range");

    const own = new FakeForge();
    const there = new FakeForge();
    there.change = null;
    there.defaultBranch = async () => "main";
    const { tasks, repos, service } = setup({
      forge: own,
      realRange: true,
      forgeFor: (repo) => (repo?.origin?.includes("elsewhere") ? there : own),
    });
    await insertDirectPrTask(tasks, repos);
    const { repo } = await repos.setup({ kind: "init", name: "elsewhere" });
    repos.configure(repo.id, { origin: "https://github.com/octo/elsewhere.git" });
    git(repo.path, "remote", "add", "origin", bare);

    const opened = await service.publication.open("ab12cd34", {
      title: "fix: the work",
      body: "why",
      repository: "elsewhere",
      branch: "fm/task-range",
    });
    expect(opened).toContain("teammate wrote this");
    expect(opened).toContain("does not follow the naming runbook");
  });
});

// Intent: issue #336 — home primary review and paired review/carry readings
// measure a separately checked-out or selected branch from the project's
// working branch, and the task's own branch from its named base_branch.
describe("review ranges for a task with its own base branch", () => {
  const gitCommit = (dir: string, args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", `user.name=${APP_GIT_NAME}`, "-c", `user.email=${APP_GIT_EMAIL}`, ...args],
      { encoding: "utf8" },
    ).trim();

  function seedBranches(origin: string, repoDir: string) {
    gitCommit(origin, ["init", "-q", "--bare", "-b", "main"]);
    gitCommit(repoDir, ["init", "-q", "-b", "main"]);
    writeFileSync(join(repoDir, "README.md"), "meter\n");
    gitCommit(repoDir, ["add", "README.md"]);
    gitCommit(repoDir, ["commit", "-q", "-m", "main"]);
    gitCommit(repoDir, ["remote", "add", "origin", origin]);
    gitCommit(repoDir, ["push", "-q", "origin", "main"]);

    gitCommit(repoDir, ["checkout", "-q", "-b", "staging"]);
    writeFileSync(join(repoDir, "STAGING.md"), "staging\n");
    gitCommit(repoDir, ["add", "STAGING.md"]);
    gitCommit(repoDir, ["commit", "-q", "-m", "staging"]);
    gitCommit(repoDir, ["push", "-q", "origin", "staging"]);

    gitCommit(repoDir, ["checkout", "-q", "-b", "release/2.x", "main"]);
    writeFileSync(join(repoDir, "RELEASE.md"), "release\n");
    gitCommit(repoDir, ["add", "RELEASE.md"]);
    gitCommit(repoDir, ["commit", "-q", "-m", "release"]);
    gitCommit(repoDir, ["push", "-q", "origin", "release/2.x"]);
    gitCommit(repoDir, ["checkout", "-q", "main"]);
  }

  describe("home primary review", () => {
    fakeCrewTimersEachTest();

    it("measures a separately checked-out branch from staging and the task's own branch from release/2.x", async () => {
      const origin = scratchDir("infinitary-home-review-origin-");
      const repoDir = scratchDir("infinitary-home-review-repo-");
      seedBranches(origin, repoDir);

      const [builderCrew, separateReviewer, ownReviewer] = [
        fakeCrewmate(),
        fakeCrewmate(),
        fakeCrewmate(),
      ];
      const h = setupCrew(builderCrew, {
        realWorkspace: true,
        crewmates: [separateReviewer, ownReviewer],
      });
      const repo = seedProject(h.db, {
        id: "repo-meter",
        name: "meter",
        path: repoDir,
        origin: "https://github.com/acme/meter.git",
        delivery: "direct-pr",
      });
      h.repos.configure(repo.id, { workingBranch: "staging" });

      const { taskId, started } = await h.supervisor.intake.commission({
        title: "Release fix",
        intent: intentOf("fix release"),
        repoId: repo.id,
        shape: { base_branch: "release/2.x", rigor_ask: "reviewed" },
      });
      await started;
      await tick();
      await reportTurn(builderCrew, taskId, "Committed the fix.");
      const worktree = h.tasks.get(taskId)?.worktreeDir;
      const ownBranch = h.tasks.get(taskId)?.branch;
      if (!worktree || !ownBranch) throw new Error("builder has no worktree");

      writeFileSync(join(worktree, "OWN.md"), "own change\n");
      gitCommit(worktree, ["add", "OWN.md"]);
      gitCommit(worktree, ["commit", "-q", "-m", "own change"]);
      const ownHead = gitCommit(worktree, ["rev-parse", "HEAD"]);

      // Check out a separate branch based on staging inside the worktree.
      gitCommit(worktree, ["checkout", "-q", "-b", "stacked/part", "origin/staging"]);
      writeFileSync(join(worktree, "PART.md"), "separate part\n");
      gitCommit(worktree, ["add", "PART.md"]);
      gitCommit(worktree, ["commit", "-q", "-m", "separate part"]);
      const partHead = gitCommit(worktree, ["rev-parse", "HEAD"]);

      // 1. Primary review while on the separate branch: measured from staging, not release/2.x.
      const { taskId: separateReviewId } = await h.supervisor.intake.commission({
        title: "Review separate part",
        intent: intentOf("review it"),
        shape: { review_of: taskId },
      });
      await vi.waitFor(() => expect(separateReviewer.promptCalls).toHaveLength(1));
      const separateBrief = separateReviewer.promptCalls[0] ?? "";
      expect(separateBrief).toContain(`git diff refs/remotes/origin/staging...${partHead}`);
      expect(separateBrief).toContain('- "PART.md"');
      expect(separateBrief).not.toContain('"RELEASE.md"');
      expect(separateBrief).not.toContain('"STAGING.md"');
      h.tasks.close(separateReviewId, { status: "done", reason: "answered", actor: "host" });

      // 2. Back on the task's own branch: primary review measures from release/2.x.
      gitCommit(worktree, ["checkout", "-q", ownBranch]);
      await h.supervisor.intake.commission({
        title: "Review own branch",
        intent: intentOf("review it"),
        shape: { review_of: taskId },
      });
      await vi.waitFor(() => expect(ownReviewer.promptCalls).toHaveLength(1));
      const ownBrief = ownReviewer.promptCalls[0] ?? "";
      expect(ownBrief).toContain(`git diff refs/remotes/origin/release/2.x...${ownHead}`);
      expect(ownBrief).toContain('- "OWN.md"');
      expect(ownBrief).not.toContain('"RELEASE.md"');
      expect(ownBrief).not.toContain('"STAGING.md"');
      await h.supervisor.disposeAll();
    });
  });

  it("measures paired review and carry readings from staging for a separate branch and from release/2.x for the task's own branch", async () => {
    const origin = scratchDir("infinitary-paired-review-origin-");
    const seed = scratchDir("infinitary-paired-review-seed-");
    const helperDir = scratchDir("infinitary-paired-review-helper-");
    seedBranches(origin, seed);

    const helper = new WorkingCopies(helperDir, { pool: false });
    const held = new Map<string, CopyingConversation>();
    const host: WorkingCopyHost<CopyingConversation> = {
      copies: helper,
      tasks: {} as never,
      hold: (task) => {
        const known = held.get(task) ?? {
          task,
          state: { running: false, closed: false } as never,
          session: null,
          opening: null,
          orders: new Map(),
          copying: new Map(),
        };
        held.set(task, known);
        return known;
      },
      remember: () => {},
      busy: () => false,
      releaseConversation: async () => {},
    };
    const sent: unknown[] = [];
    const placed = new PlacedCopies({
      tasks: {
        get: () => ({
          id: "t-paired",
          repoId: "repo-meter",
          branch: "fm/task-paired",
          deviceId: "device-1",
          shape: { kind: "implement", base_branch: "release/2.x" },
        }),
      },
      devices: {
        version: () => ({ changes: ["working-branch-prepare", "task-base-prepare"] }),
        ask: async (_deviceId: string, channel: string, args: unknown[]) => {
          sent.push({ channel, args });
          return workingCopyOrder(host, channel as never, args as never);
        },
        takesCurrentWork: () => true,
      },
      paths: {},
      homeRepo: async () => undefined,
      projectOrigin: () => origin,
      workingBranch: () => "staging",
      projects: () => ["repo-meter"],
      deviceName: () => "the other computer",
      projectName: () => "meter",
      broadcastEvent: () => {},
      now: () => 1,
      log: () => {},
      closeThere: async () => {},
      copyRecordThere: async () => {},
    } as never);

    const prepared = await placed.prepare(
      "device-1",
      "t-paired",
      "repo-meter",
      undefined,
      "fm/task-paired",
    );
    writeFileSync(join(prepared.cwd, "OWN.md"), "own change\n");
    gitCommit(prepared.cwd, ["add", "OWN.md"]);
    gitCommit(prepared.cwd, ["commit", "-q", "-m", "own change"]);
    const ownHead = gitCommit(prepared.cwd, ["rev-parse", "HEAD"]);

    gitCommit(prepared.cwd, ["fetch", "-q", "origin", "staging:refs/remotes/origin/staging"]);
    gitCommit(prepared.cwd, ["checkout", "-q", "-b", "stacked/part", "origin/staging"]);
    writeFileSync(join(prepared.cwd, "PART.md"), "separate part\n");
    gitCommit(prepared.cwd, ["add", "PART.md"]);
    gitCommit(prepared.cwd, ["commit", "-q", "-m", "separate part"]);
    const partHead = gitCommit(prepared.cwd, ["rev-parse", "HEAD"]);

    // 1. PlacedCopies.revision for the separate branch sends staging, not release/2.x.
    sent.length = 0;
    const separateRev = await placed.revision(
      "device-1",
      "t-paired",
      partHead,
      undefined,
      [],
      true,
      "stacked/part",
    );
    expect(sent).toEqual([
      {
        channel: "inf:working-copy:revision",
        args: [expect.objectContaining({ workingBranch: "staging" })],
      },
    ]);
    expect(separateRev.changedFiles).toEqual(["PART.md"]);
    expect(separateRev.base).toBe("refs/remotes/origin/staging");

    // 2. PlacedCopies.revision for the task's own branch sends release/2.x.
    sent.length = 0;
    const ownRev = await placed.revision("device-1", "t-paired", ownHead, undefined, [], true);
    expect(sent).toEqual([
      {
        channel: "inf:working-copy:revision",
        args: [expect.objectContaining({ workingBranch: "release/2.x" })],
      },
    ]);
    expect(ownRev.changedFiles).toEqual(["OWN.md"]);
    expect(ownRev.base).toBe("refs/remotes/origin/release/2.x");

    // 3. taskChangeReader paired fallback (reviewCarry.ts) scopes the override to own branch only.
    const emptyHome = scratchDir("infinitary-empty-home-");
    const record = {
      id: "t-paired",
      repoId: "repo-meter",
      branch: "fm/task-paired",
      deviceId: "device-1",
      shape: { kind: "implement" as const, base_branch: "release/2.x" },
    };
    const carryHost = {
      repos: { get: () => ({ workingBranch: "staging" }) },
      machines: {
        revision: (
          machine: string,
          taskId: string,
          headSha?: string,
          builtOn?: string,
          batchBases?: readonly string[],
          freshReading?: boolean,
          branch?: string,
        ) => placed.revision(machine, taskId, headSha, builtOn, batchBases, freshReading, branch),
      },
    };
    const expectedPartReading = await readChangeReading(prepared.cwd, partHead, {
      workingBranch: "staging",
    });
    const wrongPartReading = await readChangeReading(prepared.cwd, partHead, {
      workingBranch: "release/2.x",
    });
    expect(expectedPartReading).not.toBe(wrongPartReading);
    const separateCarry = await taskChangeReader(
      carryHost,
      record,
      "stacked/part",
    )(emptyHome, partHead);
    expect(separateCarry).toBe(expectedPartReading);

    const expectedOwnReading = await readChangeReading(prepared.cwd, ownHead, {
      workingBranch: "release/2.x",
    });
    const ownCarry = await taskChangeReader(
      carryHost,
      record,
      "fm/task-paired",
    )(emptyHome, ownHead);
    expect(ownCarry).toBe(expectedOwnReading);
  });
});
