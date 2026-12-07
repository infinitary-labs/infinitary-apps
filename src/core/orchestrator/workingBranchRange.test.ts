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
import {
  FakeForge,
  insertDirectPrTask,
  insertTask,
  setup,
} from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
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
import { WorkspaceService } from "../workspace/workspaceService";
import { KeptApproval } from "./keptApproval";
import { taskChangeReader } from "./reviewCarry";
import type { SettleServiceHost } from "./settleHost";
import { SettleLocks } from "./settleLocks";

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

  it("scopes conflict-repair and approval change readings to the pinned branch while keeping the task override for its own branch", async () => {
    const root = scratchDir("infinitary-repair-scope-");
    const bare = join(root, "origin.git");
    const repo = join(root, "repo");
    execFileSync("git", ["init", "--bare", "--initial-branch=main", bare], { stdio: "pipe" });
    execFileSync("git", ["clone", bare, repo], { stdio: "pipe" });
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@localhost");

    writeFileSync(join(repo, "README.md"), "base\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "-m", "chore: init");
    git(repo, "push", "origin", "HEAD:refs/heads/main");

    // Distinct project Working branch (staging) vs task override (release/2.x).
    git(repo, "checkout", "-b", "staging");
    writeFileSync(join(repo, "STAGING.md"), "staging line\n");
    git(repo, "add", "STAGING.md");
    git(repo, "commit", "-m", "chore: staging base");
    git(repo, "push", "origin", "HEAD:refs/heads/staging");

    git(repo, "checkout", "-b", "release/2.x", "main");
    writeFileSync(join(repo, "RELEASE.md"), "release line\n");
    git(repo, "add", "RELEASE.md");
    git(repo, "commit", "-m", "chore: release base");
    git(repo, "push", "origin", "HEAD:refs/heads/release/2.x");

    // Separately selected branch built on staging, then rebased onto a newer staging commit.
    git(repo, "checkout", "-b", "stacked/part", "staging");
    writeFileSync(join(repo, "PART.md"), "separate part\n");
    git(repo, "add", "PART.md");
    git(repo, "commit", "-m", "feat: separate part");
    const partApproved = git(repo, "rev-parse", "HEAD");

    git(repo, "checkout", "staging");
    writeFileSync(join(repo, "STAGING2.md"), "newer staging\n");
    git(repo, "add", "STAGING2.md");
    git(repo, "commit", "-m", "chore: advance staging");
    const newStagingBase = git(repo, "rev-parse", "HEAD");
    git(repo, "push", "origin", "HEAD:refs/heads/staging");

    git(repo, "checkout", "stacked/part");
    git(repo, "rebase", "staging");
    const partRepaired = git(repo, "rev-parse", "HEAD");

    // Task's own branch built on release/2.x, then rebased onto a newer release/2.x commit.
    git(repo, "checkout", "-b", "fm/task-ab12cd34", "release/2.x");
    writeFileSync(join(repo, "OWN.md"), "own change\n");
    git(repo, "add", "OWN.md");
    git(repo, "commit", "-m", "feat: own change");
    const ownApproved = git(repo, "rev-parse", "HEAD");

    git(repo, "checkout", "release/2.x");
    writeFileSync(join(repo, "RELEASE2.md"), "newer release\n");
    git(repo, "add", "RELEASE2.md");
    git(repo, "commit", "-m", "chore: advance release");
    const newReleaseBase = git(repo, "rev-parse", "HEAD");
    git(repo, "push", "origin", "HEAD:refs/heads/release/2.x");

    git(repo, "checkout", "fm/task-ab12cd34");
    git(repo, "rebase", "release/2.x");
    const ownRepaired = git(repo, "rev-parse", "HEAD");
    git(repo, "fetch", "origin");

    const expectedPartApproved = await readChangeReading(repo, partApproved, {
      workingBranch: "staging",
    });
    const expectedPartRepaired = await readChangeReading(repo, partRepaired, {
      workingBranch: "staging",
    });
    const wrongPartApproved = await readChangeReading(repo, partApproved, {
      workingBranch: "release/2.x",
    });
    const wrongPartRepaired = await readChangeReading(repo, partRepaired, {
      workingBranch: "release/2.x",
    });
    expect(expectedPartApproved).toBeTruthy();
    expect(expectedPartRepaired).toBeTruthy();
    expect(expectedPartApproved).not.toBe(wrongPartApproved);
    expect(expectedPartRepaired).not.toBe(wrongPartRepaired);

    const expectedOwnApproved = await readChangeReading(repo, ownApproved, {
      workingBranch: "release/2.x",
    });
    const expectedOwnRepaired = await readChangeReading(repo, ownRepaired, {
      workingBranch: "release/2.x",
    });
    const wrongOwnApproved = await readChangeReading(repo, ownApproved, {
      workingBranch: "staging",
    });
    const wrongOwnRepaired = await readChangeReading(repo, ownRepaired, {
      workingBranch: "staging",
    });
    expect(expectedOwnApproved).toBeTruthy();
    expect(expectedOwnRepaired).toBeTruthy();
    expect(expectedOwnApproved).not.toBe(wrongOwnApproved);
    expect(expectedOwnRepaired).not.toBe(wrongOwnRepaired);

    const forge = new FakeForge();
    const { db, tasks, repos, service } = setup({ forge });
    seedProject(db, {
      id: "repo-meter",
      name: "meter",
      path: repo,
      origin: "https://github.com/acme/meter.git",
      delivery: "direct-pr",
    });
    repos.configure("repo-meter", { workingBranch: "staging" });
    insertTask(tasks, {
      repoId: "repo-meter",
      repoDir: repo,
      worktreeDir: repo,
      shape: { kind: "implement", base_branch: "release/2.x" },
    });
    const repoId = "repo-meter";
    const workspace = new WorkspaceService(
      {
        worktreesDir: join(root, "wt"),
        worktreePoolDir: join(root, "pool"),
        worktreeTrashDir: join(root, "trash"),
        defaultWorkspaceDir: join(root, "ws"),
      },
      { pool: false, workingBranch: () => repos.get(repoId)?.workingBranch },
    );

    // 1. conflictRepair for a separately selected branch uses staging, not release/2.x.
    const partAuth = standingApproval({
      id: "appr-part",
      approvedHead: partApproved,
      target: {
        repoId,
        host: "github.com",
        owner: "acme",
        name: "meter",
        prNumber: 77,
        branch: "stacked/part",
        delivery: "direct-pr",
        method: "squash",
      },
    });
    seedDelivery(tasks, "ab12cd34", {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: ownApproved,
      reviewSha: partApproved,
      reviewVerdict: "pass",
      mergeAuthorization: partAuth,
    });
    const partReply = await service.checkTool.checkForCrew("ab12cd34", {
      conflictRepair: {
        fromHead: partApproved,
        toHead: partRepaired,
        newBase: newStagingBase,
        impact: "none",
        changedPaths: [],
        evidence: "Rebased stacked/part cleanly onto staging.",
        validation: "Unit suite passed after rebase.",
      },
    });
    expect(partReply).not.toContain("refused");
    expect(partReply).not.toContain("former address");
    const afterPart = tasks.get("ab12cd34")?.delivery;
    expect(afterPart?.mergeAuthorization?.changeReading).toBe(expectedPartApproved);
    expect(afterPart?.mergeAuthorization?.changeReading).not.toBe(wrongPartApproved);
    expect(afterPart?.mergeAuthorization?.lineage[0]?.changeReading).toBe(expectedPartRepaired);
    expect(afterPart?.mergeAuthorization?.lineage[0]?.changeReading).not.toBe(wrongPartRepaired);
    expect(afterPart?.versionReadings?.[partApproved]).toBe(expectedPartApproved);
    expect(afterPart?.versionReadings?.[partRepaired]).toBe(expectedPartRepaired);

    // 2. Positive path: conflictRepair for the task's own branch keeps release/2.x.
    const ownAuth = standingApproval({
      id: "appr-own",
      approvedHead: ownApproved,
      target: {
        repoId,
        host: "github.com",
        owner: "acme",
        name: "meter",
        prNumber: 23,
        branch: "fm/task-ab12cd34",
        delivery: "direct-pr",
        method: "squash",
      },
    });
    seedDelivery(tasks, "ab12cd34", {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: ownApproved,
      reviewSha: ownApproved,
      reviewVerdict: "pass",
      mergeAuthorization: ownAuth,
      versionReadings: {},
    });
    const ownReply = await service.checkTool.checkForCrew("ab12cd34", {
      conflictRepair: {
        fromHead: ownApproved,
        toHead: ownRepaired,
        newBase: newReleaseBase,
        impact: "none",
        changedPaths: [],
        evidence: "Rebased own branch cleanly onto release/2.x.",
        validation: "Unit suite passed after rebase.",
      },
    });
    expect(ownReply).not.toContain("refused");
    expect(ownReply).not.toContain("former address");
    const afterOwn = tasks.get("ab12cd34")?.delivery;
    expect(afterOwn?.mergeAuthorization?.changeReading).toBe(expectedOwnApproved);
    expect(afterOwn?.mergeAuthorization?.changeReading).not.toBe(wrongOwnApproved);
    expect(afterOwn?.mergeAuthorization?.lineage[0]?.changeReading).toBe(expectedOwnRepaired);
    expect(afterOwn?.mergeAuthorization?.lineage[0]?.changeReading).not.toBe(wrongOwnRepaired);
    expect(afterOwn?.versionReadings?.[ownApproved]).toBe(expectedOwnApproved);
    expect(afterOwn?.versionReadings?.[ownRepaired]).toBe(expectedOwnRepaired);

    // 3. KeptApproval.storeApprovalReading pins authorization.target.branch even without checkTarget.
    const keptHost = { tasks, repos, workspace } as unknown as SettleServiceHost;
    const kept = new KeptApproval(keptHost, new SettleLocks(keptHost));
    seedDelivery(tasks, "ab12cd34", {
      prNumber: 23,
      headSha: ownApproved,
      reviewSha: partApproved,
      reviewVerdict: "pass",
      checkTarget: undefined,
      mergeAuthorization: partAuth,
      versionReadings: {},
    });
    await kept.storeApprovalReading("ab12cd34", partAuth);
    expect(tasks.get("ab12cd34")?.delivery?.mergeAuthorization?.changeReading).toBe(
      expectedPartApproved,
    );

    seedDelivery(tasks, "ab12cd34", {
      prNumber: 23,
      headSha: ownApproved,
      reviewSha: ownApproved,
      reviewVerdict: "pass",
      checkTarget: undefined,
      mergeAuthorization: ownAuth,
      versionReadings: {},
    });
    await kept.storeApprovalReading("ab12cd34", ownAuth);
    expect(tasks.get("ab12cd34")?.delivery?.mergeAuthorization?.changeReading).toBe(
      expectedOwnApproved,
    );
  });
});
