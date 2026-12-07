import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  baseBranchRefusal,
  effectiveBaseBranch,
  needsBaseBranchAsk,
  supportsCustomBaseBranch,
} from "@shared/baseBranch";
import { deliveryForRecord } from "@shared/repos";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FakeForge,
  insertDirectPrTask,
  setup as setupPrCi,
} from "../../../tests/helpers/prCiHarness";
import { guardApiWrite } from "../forge/apiWriteGuard";
import { wayToSend } from "../forge/mergeWays";
import { WorkingCopies } from "../helper/workingCopies";
import { HostOps } from "../orchestrator/hostOps";
import {
  customBaseForStart,
  prepareMovedHomeWorktree,
  prepareStartBase,
  stampResolvedBase,
} from "../orchestrator/startBase";
import { handOffShape, mergesInOwnBatch, workShape } from "../orchestrator/workShape";
import { appPathsFor } from "../paths";
import { PlacedCopies } from "../placed/placedCopies";
import { openDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { bundleRef } from "./bundles";
import { RepoRegistry } from "./repoRegistry";
import { markedTaskBase } from "./taskBranches";
import { packWork } from "./workMove";
import { WorkspaceService } from "./workspaceService";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

const cleanupDirs: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (cleanupDirs.length) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("custom base branch validation and precedence", () => {
  it("validates plain branch names and refuses invalid git refs", () => {
    expect(baseBranchRefusal("staging")).toBeUndefined();
    expect(baseBranchRefusal("release/2.x")).toBeUndefined();
    expect(baseBranchRefusal("feat/sub_branch-1")).toBeUndefined();

    expect(baseBranchRefusal("")).toMatch(/empty/i);
    expect(baseBranchRefusal("-bad")).toMatch(/hyphen/);
    expect(baseBranchRefusal("refs/heads/main")).toMatch(/without "refs\/"/);
    expect(baseBranchRefusal("a..b")).toMatch(/two dots/);
    expect(baseBranchRefusal("a//b")).toMatch(/slash/);
    expect(baseBranchRefusal("bad branch")).toMatch(/space or a control/);
    expect(baseBranchRefusal("foo.lock")).toMatch(/\.lock/);
  });

  it("prefers prepared resolved_base over everything, excludes task-to-task starts, and checks PR support", () => {
    const prRepo = {
      kind: "project" as const,
      delivery: "direct-pr" as const,
      origin: "https://github.com/o/r.git",
      host: { kind: "github" as const, name: "github.com" },
      workingBranch: "staging",
    };
    expect(supportsCustomBaseBranch(prRepo)).toBe(true);
    expect(supportsCustomBaseBranch({ ...prRepo, delivery: "local-only" })).toBe(false);

    // Authoritative resolved_base wins even after project workingBranch changes
    expect(
      effectiveBaseBranch(
        { shape: { resolved_base: { branch: "release/2.x", sha: "aaa" } } },
        { ...prRepo, workingBranch: "other" },
      ),
    ).toBe("release/2.x");
    expect(
      effectiveBaseBranch({ shape: { resolved_base: { branch: null, sha: "aaa" } } }, prRepo),
    ).toBeUndefined();

    // Task-to-task starts never inherit repo.workingBranch
    expect(effectiveBaseBranch({ shape: { branch_from: "INA-1" } }, prRepo)).toBeUndefined();
    expect(effectiveBaseBranch({ shape: { start_at_approval: "INA-1" } }, prRepo)).toBeUndefined();

    // Explicit use_default_base overrides repo.workingBranch
    expect(effectiveBaseBranch({ shape: { use_default_base: true } }, prRepo)).toBeUndefined();

    // Per-task base_branch wins over repo.workingBranch
    expect(effectiveBaseBranch({ shape: { base_branch: "release/2.x" } }, prRepo)).toBe(
      "release/2.x",
    );
    expect(effectiveBaseBranch({ shape: {} }, prRepo)).toBe("staging");
    expect(
      effectiveBaseBranch({ shape: {} }, { ...prRepo, workingBranch: undefined }),
    ).toBeUndefined();

    // needsBaseBranchAsk holds unanswered change tasks and releases on explicit choice
    const askRepo = { ...prRepo, askBaseBranch: true };
    expect(needsBaseBranchAsk({ kind: "work", shape: { kind: "fix" } }, askRepo)).toBe(true);
    expect(
      needsBaseBranchAsk(
        { kind: "work", shape: { kind: "fix", base_branch: "release/2.x" } },
        askRepo,
      ),
    ).toBe(false);
    expect(
      needsBaseBranchAsk({ kind: "work", shape: { kind: "fix", use_default_base: true } }, askRepo),
    ).toBe(false);
    expect(needsBaseBranchAsk({ kind: "work", shape: { kind: "plan" } }, askRepo)).toBe(false);
  });
});

describe("project-level workingBranch and askBaseBranch settings", () => {
  it("persists, clears, validates, and guards non-PR and personal workspaces in RepoRegistry", async () => {
    const root = scratch("inf-base-reg-");
    const db = openDatabase(root);
    const paths = appPathsFor(root);
    const registry = new RepoRegistry(db, paths.fleetDir);
    const repoDir = join(root, "app");
    git(root, "init", "--initial-branch=main", repoDir);
    git(repoDir, "config", "user.name", "Test");
    git(repoDir, "config", "user.email", "test@localhost");
    git(repoDir, "commit", "--allow-empty", "-m", "chore: init");
    git(repoDir, "remote", "add", "origin", "https://github.com/octo/app.git");

    const { repo } = await registry.setup({ kind: "adopt", path: repoDir });
    // Local-only refuses custom base branch settings
    registry.configure(repo.id, { delivery: "local-only" });
    expect(() => registry.configure(repo.id, { workingBranch: "staging" })).toThrow(
      /pull requests/i,
    );
    expect(() => registry.configure(repo.id, { askBaseBranch: true })).toThrow(/pull requests/i);

    registry.configure(repo.id, { delivery: "direct-pr" });
    expect(repo.workingBranch).toBeUndefined();
    expect(repo.askBaseBranch).toBeUndefined();

    const updated = registry.configure(repo.id, {
      workingBranch: "staging",
      askBaseBranch: true,
    });
    expect(updated.workingBranch).toBe("staging");
    expect(updated.askBaseBranch).toBe(true);

    // Reload from SQLite
    const reloaded = new RepoRegistry(db, paths.fleetDir).get(repo.id);
    expect(reloaded?.workingBranch).toBe("staging");
    expect(reloaded?.askBaseBranch).toBe(true);

    // Invalid branch refused
    expect(() => registry.configure(repo.id, { workingBranch: "-invalid" })).toThrow(/hyphen/);

    // Clearing restores default
    const cleared = registry.configure(repo.id, { workingBranch: null, askBaseBranch: false });
    expect(cleared.workingBranch).toBeUndefined();
    expect(cleared.askBaseBranch).toBeUndefined();

    // Personal workspace refuses base branch settings
    const personal = registry.ensurePersonal(join(root, "personal"));
    expect(() => registry.configure(personal.id, { workingBranch: "staging" })).toThrow(
      /personal workspace/i,
    );
    expect(() => registry.configure(personal.id, { askBaseBranch: true })).toThrow(
      /personal workspace/i,
    );

    db.close();
  });
});

describe("WorkspaceService custom base branch dispatch", () => {
  it("starts named tasks on diverged upstream release/2.x and unselected tasks on main, even with a stale fork", async () => {
    const root = scratch("inf-base-ws-");
    const upstream = join(root, "upstream.git");
    const fork = join(root, "fork.git");
    const seed = join(root, "seed");
    const clone = join(root, "clone");

    git(root, "init", "--bare", "--initial-branch=main", upstream);
    git(root, "init", "--bare", "--initial-branch=main", fork);
    git(root, "init", "--initial-branch=main", seed);
    git(seed, "config", "user.name", "Test");
    git(seed, "config", "user.email", "test@localhost");
    writeFileSync(join(seed, "README.md"), "base\n");
    git(seed, "add", ".");
    git(seed, "commit", "-m", "chore: initial");
    git(seed, "remote", "add", "origin", upstream);
    git(seed, "push", "origin", "main");
    const mainSha = git(seed, "rev-parse", "HEAD");

    // Diverged release/2.x branch pushed to both upstream and fork (fork lags behind)
    git(seed, "checkout", "-b", "release/2.x");
    writeFileSync(join(seed, "release.txt"), "v2.0\n");
    git(seed, "add", ".");
    git(seed, "commit", "-m", "chore: release 2.0");
    git(seed, "push", fork, "release/2.x");
    const staleForkSha = git(seed, "rev-parse", "HEAD");

    // Upstream release/2.x moves ahead of the stale fork
    writeFileSync(join(seed, "release.txt"), "v2.1\n");
    git(seed, "add", ".");
    git(seed, "commit", "-m", "chore: release 2.1");
    git(seed, "push", "origin", "release/2.x");
    const upstreamReleaseSha = git(seed, "rev-parse", "HEAD");
    expect(upstreamReleaseSha).not.toBe(mainSha);
    expect(upstreamReleaseSha).not.toBe(staleForkSha);

    git(root, "clone", upstream, clone);
    const workspace = new WorkspaceService(appPathsFor(root));

    // Named task 1 with fork pushOrigin still fetches upstream release/2.x and pushes to fork
    const ws1 = await workspace.createTaskWorktree(
      "task-rel-1",
      clone,
      undefined,
      { origin: upstream, pushOrigin: fork },
      "inf/rel-one",
      "release/2.x",
    );
    expect(git(ws1.cwd, "rev-parse", "HEAD")).toBe(upstreamReleaseSha);
    git(ws1.cwd, "config", "user.name", "Test");
    git(ws1.cwd, "config", "user.email", "test@localhost");
    writeFileSync(join(ws1.cwd, "task1.txt"), "hello\n");
    git(ws1.cwd, "add", "task1.txt");
    git(ws1.cwd, "commit", "-m", "feat(rel): fork task commit");
    const task1Sha = git(ws1.cwd, "rev-parse", "HEAD");
    git(ws1.cwd, "push");
    expect(git(fork, "rev-parse", "refs/heads/inf/rel-one")).toBe(task1Sha);
    expect(() => git(upstream, "rev-parse", "refs/heads/inf/rel-one")).toThrow();

    // Retry of the already-prepared worktree recovers the original starting SHA via recoveredBase
    // WITHOUT reporting acquired (no false new-copy), and routedReviewBase returns the persisted custom ref
    const ws1Retry = await workspace.createTaskWorktree(
      "task-rel-1",
      clone,
      undefined,
      { origin: upstream, pushOrigin: fork },
      "inf/rel-one",
      "release/2.x",
    );
    expect(ws1Retry.acquired).toBeUndefined();
    expect(ws1Retry.recoveredBase?.sha).toBe(upstreamReleaseSha);
    expect(ws1Retry.recoveredBase?.branch).toBe("release/2.x");
    expect(await workspace.routedReviewBase(clone, ws1.branch)).toMatch(
      /^refs\/remotes\/.*\/release\/2\.x$/,
    );

    // Named task 2 starts at upstream release/2.x
    const ws2 = await workspace.createTaskWorktree(
      "task-rel-2",
      clone,
      undefined,
      undefined,
      "inf/rel-two",
      "release/2.x",
    );
    expect(git(ws2.cwd, "rev-parse", "HEAD")).toBe(upstreamReleaseSha);

    // Unselected task keeps main
    const wsMain = await workspace.createTaskWorktree(
      "task-main",
      clone,
      undefined,
      undefined,
      "inf/on-main",
    );
    expect(git(wsMain.cwd, "rev-parse", "HEAD")).toBe(mainSha);

    // Missing custom base branch is refused, never silently falling back to main
    await expect(
      workspace.createTaskWorktree(
        "task-missing",
        clone,
        undefined,
        undefined,
        "inf/missing",
        "release/does-not-exist",
      ),
    ).rejects.toThrow(/release\/does-not-exist/);

    // Mismatched expectedOrigin is refused before checkout
    await expect(
      workspace.createTaskWorktree(
        "task-wrong-origin",
        clone,
        undefined,
        undefined,
        "inf/wrong-origin",
        "release/2.x",
        "https://github.com/other/repo.git",
      ),
    ).rejects.toThrow(/no longer matches the approved project address/i);

    // Deleting release/2.x upstream refuses dispatch even though refs/remotes/origin/release/2.x is cached locally
    git(upstream, "branch", "-D", "release/2.x");
    await expect(
      workspace.createTaskWorktree(
        "task-deleted-upstream",
        clone,
        undefined,
        undefined,
        "inf/deleted-upstream",
        "release/2.x",
      ),
    ).rejects.toThrow(/release\/2\.x/);
  });
});

describe("guardApiWrite protects custom base branches", () => {
  it("refuses raw ref moves targeting the custom base branch while allowing task branches", async () => {
    await expect(
      guardApiWrite(
        "github",
        {
          method: "PATCH",
          path: "/repos/o/r/git/refs/heads/release/2.x",
          rest: "git/refs/heads/release/2.x",
          own: true,
          write: true,
          rerun: false,
        },
        { sha: "abc" },
        async () => "main",
        ["release/2.x"],
      ),
    ).rejects.toThrow(/merge card/i);

    await expect(
      guardApiWrite(
        "github",
        {
          method: "PATCH",
          path: "/repos/o/r/git/refs/heads/inf/my-task",
          rest: "git/refs/heads/inf/my-task",
          own: true,
          write: true,
          rerun: false,
        },
        { sha: "abc" },
        async () => "main",
        ["release/2.x"],
      ),
    ).resolves.toBeUndefined();
  });
});

describe("handOffShape and TaskService base_branch edits", () => {
  it("validates base_branch, rejects branch_from + base_branch together, enforces askBaseBranch hold, and allows pre-start edits", async () => {
    const root = scratch("inf-base-task-");
    const db = openDatabase(root);
    const tasks = new TaskService({ db });

    const a = seedTask(tasks, {
      id: "task-a",
      title: "First task",
      repoId: "repo-1",
      status: "queued",
    });
    const shapeOk = handOffShape(tasks, { base_branch: "release/2.x" }, "repo-1");
    expect(shapeOk).toEqual({ base_branch: "release/2.x" });

    const shapeInvalid = handOffShape(tasks, { base_branch: "-bad" }, "repo-1");
    expect(shapeInvalid).toHaveProperty("refused");

    const shapeConflict = handOffShape(
      tasks,
      { branch_from: a.key || a.id, base_branch: "release/2.x" },
      "repo-1",
    );
    expect(shapeConflict).toEqual({
      refused: "Choose either branch_from or base_branch, not both.",
    });

    const b = seedTask(tasks, {
      id: "task-b",
      title: "Second task",
      repoId: "repo-1",
      status: "queued",
    });
    tasks.updateFields(b.id, { baseBranch: "release/2.x" }, "firstmate");
    expect(tasks.get(b.id)?.shape?.base_branch).toBe("release/2.x");

    tasks.updateFields(b.id, { baseBranch: "" }, "firstmate");
    expect(tasks.get(b.id)?.shape?.base_branch).toBeUndefined();

    // askBaseBranch holds unanswered change starts and releases on use_default_base or base_branch;
    // stampResolvedBase locks the prepared base against later repo.workingBranch edits
    const regRoot = scratch("inf-base-ask-");
    const paths = appPathsFor(regRoot);
    const repos = new RepoRegistry(db, paths.fleetDir);
    const repoDir = join(regRoot, "app");
    git(regRoot, "init", "--initial-branch=main", repoDir);
    git(repoDir, "config", "user.name", "Test");
    git(repoDir, "config", "user.email", "test@localhost");
    git(repoDir, "commit", "--allow-empty", "-m", "chore: init");
    git(repoDir, "remote", "add", "origin", "https://github.com/octo/ask-app.git");
    const { repo } = await repos.setup({ kind: "adopt", path: repoDir });
    repos.configure(repo.id, {
      delivery: "direct-pr",
      askBaseBranch: true,
      workingBranch: "staging",
    });

    const c = seedTask(tasks, {
      id: "task-c",
      title: "Needs base ask",
      repoId: repo.id,
      status: "queued",
      shape: { kind: "fix" },
    });
    expect(() => customBaseForStart(tasks.get(c.id), repo.id, repos, false)).toThrow(
      /asks for a base branch/i,
    );

    tasks.updateFields(c.id, { useDefaultBase: true }, "firstmate");
    expect(customBaseForStart(tasks.get(c.id), repo.id, repos, false)).toBeUndefined();
    stampResolvedBase(tasks, c.id, tasks.get(c.id), undefined, "deadbeef", false);
    repos.configure(repo.id, { workingBranch: "release/3.x" });
    expect(effectiveBaseBranch(tasks.get(c.id), repos.get(repo.id))).toBeUndefined();

    // Distinct custom base on a batched repo stays outside the default-branch batch
    // while preserving the exact prepared branch name
    repos.configure(repo.id, { delivery: "queue-pr", askBaseBranch: false, workingBranch: null });
    const d = seedTask(tasks, {
      id: "task-d",
      title: "Batched custom base",
      repoId: repo.id,
      status: "queued",
      shape: { kind: "fix", base_branch: "release/2.x" },
    });
    stampResolvedBase(tasks, d.id, tasks.get(d.id), "release/2.x", "cafebabe", false);
    expect(tasks.get(d.id)?.shape?.resolved_base).toEqual({
      branch: "release/2.x",
      sha: "cafebabe",
    });
    expect(mergesInOwnBatch(tasks.get(d.id), repos.get(repo.id))).toBe(false);

    // Pre-update active task (already has branch, no resolved_base) never inherits a new workingBranch
    // and non-change tasks (plan) never inherit workingBranch
    repos.configure(repo.id, { workingBranch: "release/4.x" });
    expect(
      effectiveBaseBranch(
        { branch: "inf/old-active", startedAt: 1000, shape: { kind: "fix" } },
        repos.get(repo.id),
      ),
    ).toBeUndefined();
    expect(
      effectiveBaseBranch({ kind: "work", shape: { kind: "plan" } }, repos.get(repo.id)),
    ).toBeUndefined();

    // Switching project delivery to local-only mid-flight retains PR delivery for prepared custom-base task,
    // while an explicit task-level local-only ask is NOT masked (so taskFieldEdits refusal still fires)
    expect(deliveryForRecord(tasks.get(d.id) ?? {}, "local-only")).toBe("direct-pr");
    expect(
      deliveryForRecord(
        { shape: { ...tasks.get(d.id)?.shape, policies: { delivery: "local-only" } } },
        "direct-pr",
      ),
    ).toBe("local-only");

    // prepareStartBase compares against the host default branch (not local origin/HEAD):
    // 1) When local origin/HEAD is main but host default is develop, explicit "main" stays custom!
    // 2) When host default is unreadable (undefined), explicit "main" stays custom!
    // 3) When host default IS "main", explicit "main" normalizes to resolved_base.branch = null
    //    so every caller (publication, checks, cards, merge) keeps it batched without an extra arg.
    expect(deliveryForRecord(tasks.get(d.id) ?? {}, "queue-pr")).toBe("direct-pr");
    expect(mergesInOwnBatch(tasks.get(d.id), repos.get(repo.id), "own")).toBe(false);
    const eMain = seedTask(tasks, {
      id: "task-e-main",
      title: "Explicit main stays batched",
      repoId: repo.id,
      status: "queued",
      shape: { kind: "fix", base_branch: "main" },
    });
    const prepDevelop = await prepareStartBase(
      tasks,
      repos,
      eMain.id,
      tasks.get(eMain.id),
      repo.id,
      false,
      repoDir,
      async () => "develop",
    );
    expect(prepDevelop.customBase).toBe("main");
    const prepUnreadable = await prepareStartBase(
      tasks,
      repos,
      eMain.id,
      tasks.get(eMain.id),
      repo.id,
      false,
      repoDir,
      async () => undefined,
    );
    expect(prepUnreadable.customBase).toBe("main");
    const prepMain = await prepareStartBase(
      tasks,
      repos,
      eMain.id,
      tasks.get(eMain.id),
      repo.id,
      false,
      repoDir,
      async () => "main",
    );
    expect(prepMain.customBase).toBeUndefined();
    prepMain.stamp("1234abcd");
    expect(tasks.get(eMain.id)?.shape?.resolved_base).toEqual({ branch: null, sha: "1234abcd" });
    expect(deliveryForRecord(tasks.get(eMain.id) ?? {}, "queue-pr")).toBe("queue-pr");
    expect(mergesInOwnBatch(tasks.get(eMain.id), repos.get(repo.id), "own")).toBe(true);

    // Filing refuses base_branch with in_folder or local-only delivery_ask
    expect(
      handOffShape(tasks, { base_branch: "release/2.x", in_folder: true }, repo.id),
    ).toHaveProperty("refused");
    expect(
      handOffShape(tasks, { base_branch: "release/2.x", delivery_ask: "local-only" }, repo.id),
    ).toHaveProperty("refused");

    // Stronger-model replacement (workShape escalation) inherits recorded base_branch
    const prevTask = tasks.get(d.id);
    if (!prevTask) throw new Error("expected task-d");
    const escalated = workShape(tasks, undefined, {
      previous: prevTask,
      stamp: { from: d.id, attempt: 1, floor: "high" },
      facts: {} as never,
    });
    expect(escalated.base_branch).toBe("release/2.x");

    db.close();
  });
});

describe("ChangePublication custom base branch delivery", () => {
  it("opens PR targeting custom base_branch, refuses mismatched existing PR, excludes release-only teammate commits with realRange, and keeps custom PR out of batches", async () => {
    const forge = new FakeForge({ kind: "github" });
    forge.change = null;
    const opened: Array<{ branch: string; base?: string }> = [];
    const origOpen = forge.openChange.bind(forge);
    forge.openChange = async (input) => {
      opened.push({ branch: input.branch, base: input.base });
      return origOpen(input);
    };
    const { tasks, repos, service } = setupPrCi({
      forge,
      realRange: true,
      namingRule: () => ({
        pattern: "^(feat|fix|chore|docs|refactor|test|perf)(\\([^)]+\\))?!?: .+",
        message: "Use conventional commits",
      }),
    });
    await insertDirectPrTask(tasks, repos, {
      shape: { kind: "fix", base_branch: "release/2.x" },
    });
    const task = tasks.get("ab12cd34");
    if (!task) throw new Error("expected seeded task");
    const repo = task.repoId ? repos.get(task.repoId) : undefined;
    expect(mergesInOwnBatch(task, repo ? { ...repo, delivery: "queue-pr" } : undefined)).toBe(
      false,
    );
    const bare = scratch("inf-base-pub-bare-");
    git(bare, "init", "--bare", "--initial-branch=main", ".");
    if (repo?.origin) {
      git(task.repoDir, "remote", "add", "origin", repo.origin);
      git(task.repoDir, "config", `url.${bare}.insteadOf`, repo.origin);
    } else {
      git(task.repoDir, "remote", "add", "origin", bare);
    }
    git(task.repoDir, "push", "origin", "HEAD:refs/heads/main");

    // Diverged release/2.x with a non-conventional teammate commit that must be excluded from range
    git(task.repoDir, "checkout", "-b", "release/2.x");
    git(
      task.repoDir,
      "-c",
      "user.name=Teammate",
      "-c",
      "user.email=t@localhost",
      "commit",
      "--allow-empty",
      "-m",
      "teammate release prep without conventional prefix",
    );
    git(task.repoDir, "push", "origin", "release/2.x");

    // Task branch starts from release/2.x with a valid conventional commit
    git(task.repoDir, "checkout", "-b", task.branch);
    git(
      task.repoDir,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--allow-empty",
      "-m",
      "fix(base): apply release fix",
    );
    git(task.repoDir, "push", "origin", task.branch);

    // Proof that measuring against main WOULD fail specifically on the teammate's non-conventional commit
    await expect(
      service.publication.open(task.id, {
        title: "fix(base): apply release fix",
        body: "Targets main",
        base: "main",
      }),
    ).resolves.toMatch(/teammate release prep without conventional prefix/i);

    // Measuring against release/2.x excludes the teammate commit and opens targeting release/2.x
    const out = await service.publication.open(task.id, {
      title: "fix(base): apply release fix",
      body: "Targets release/2.x",
    });
    expect(out).not.toMatch(/cannot|refused/i);
    expect(opened).toEqual([{ branch: task.branch, base: "release/2.x" }]);

    // wayToSend passes the PR's target branch to forge.mergeWays
    const seenBranches: Array<string | undefined> = [];
    const way = await wayToSend(
      {
        place: "GitHub",
        label: () => "#42",
        mergeWays: async (branch?: string) => {
          seenBranches.push(branch);
          return { squash: true, rebase: false, merge: false };
        },
      },
      { branch: task.branch, base: "release/2.x", headSha: "abc", url: null, number: 42 },
    );
    expect(way).toBe("squash");
    expect(seenBranches).toEqual(["release/2.x"]);

    // Mismatched existing PR targeting main instead of release/2.x must be refused
    forge.change = {
      number: 99,
      branch: task.branch,
      base: "main",
      headSha: git(task.repoDir, "rev-parse", "HEAD"),
      url: "https://github.com/o/r/pull/99",
      title: "fix(base): old PR",
    };
    const mismatch = await service.publication.open(task.id, {
      title: "fix(base): apply release fix",
      body: "Targets release/2.x",
    });
    expect(mismatch).toMatch(/targets main, not release\/2\.x/i);
  });
});

describe("PlacedCopies custom base branch contract guard", () => {
  it("sends baseBranch to updated paired computers and refuses older computers", async () => {
    const root = scratch("inf-base-placed-");
    const db = openDatabase(root);
    const paths = appPathsFor(root);
    const tasks = new TaskService({ db });
    const repoDir = join(root, "repo");
    git(root, "init", "--initial-branch=main", repoDir);
    git(repoDir, "remote", "add", "origin", "https://github.com/octo/meterlab.git");
    const task = seedTask(tasks, {
      id: "placed-1",
      title: "Placed custom base",
      repoId: "repo-1",
      status: "queued",
    });

    const sent: unknown[] = [];
    const makeCopies = (changes: string[]) =>
      new PlacedCopies({
        tasks,
        devices: {
          takesCurrentWork: () => true,
          version: () => ({ major: 15, changes }),
          ask: async (_id: string, _channel: string, req: unknown) => {
            sent.push(req);
            return { dir: "/remote/wt", branch: "inf/placed-1", cloned: false };
          },
        } as unknown as ConstructorParameters<typeof PlacedCopies>[0]["devices"],
        paths,
        homeRepo: async () => repoDir,
        projectOrigin: () => "https://github.com/octo/meterlab.git",
        projects: () => ["repo-1"],
        deviceName: () => "Studio Mac",
        projectName: () => "meterlab",
        broadcastEvent: vi.fn(),
        now: () => 1_000,
        log: vi.fn(),
        closeThere: async () => {},
        copyRecordThere: async () => {},
      });

    // Older paired computer without custom-base-branch is refused both prepare AND moveIn
    const older = makeCopies([]);
    await expect(
      older.prepare("dev-1", task.id, "repo-1", undefined, "inf/placed-1", "release/2.x"),
    ).rejects.toThrow(/Studio Mac must be updated.*release\/2\.x/);
    stampResolvedBase(tasks, task.id, tasks.get(task.id), "release/2.x", "b".repeat(40), false);
    await expect(
      older.moveIn("dev-1", task.id, "attempt-1", {
        repoId: "repo-1",
        head: "c".repeat(40),
        branch: "inf/placed-1",
        pack: join(root, "missing.pack"),
      }),
    ).rejects.toThrow(/Studio Mac must be updated.*release\/2\.x/);

    // Updated paired computer receives baseBranch and forwards recoveredBase
    const updated = makeCopies(["custom-base-branch"]);
    const copy = await updated.prepare(
      "dev-1",
      task.id,
      "repo-1",
      undefined,
      "inf/placed-1",
      "release/2.x",
    );
    expect(copy.branch).toBe("inf/placed-1");
    expect(sent).toHaveLength(1);
    expect((sent[0] as [{ baseBranch?: string }])[0].baseBranch).toBe("release/2.x");

    // Reused paired copy returns recoveredBase without claiming a new acquisition
    const recoveredCopies = new PlacedCopies({
      tasks,
      devices: {
        takesCurrentWork: () => true,
        version: () => ({ major: 15, changes: ["custom-base-branch"] }),
        ask: async () => ({
          dir: "/remote/wt",
          branch: "inf/placed-1",
          cloned: false,
          recoveredBase: {
            ref: "refs/remotes/origin/release/2.x",
            sha: "a".repeat(40),
            branch: "release/2.x",
          },
        }),
      } as unknown as ConstructorParameters<typeof PlacedCopies>[0]["devices"],
      paths,
      homeRepo: async () => repoDir,
      projectOrigin: () => "https://github.com/octo/meterlab.git",
      projects: () => ["repo-1"],
      deviceName: () => "Studio Mac",
      projectName: () => "meterlab",
      broadcastEvent: vi.fn(),
      now: () => 1_000,
      log: vi.fn(),
      closeThere: async () => {},
      copyRecordThere: async () => {},
    });
    const reused = await recoveredCopies.prepare(
      "dev-1",
      task.id,
      "repo-1",
      undefined,
      "inf/placed-1",
      "release/2.x",
    );
    expect(reused.acquired).toBeUndefined();
    expect(reused.recoveredBase).toEqual({
      ref: "refs/remotes/origin/release/2.x",
      sha: "a".repeat(40),
      branch: "release/2.x",
    });

    // Updated paired computer receives resolvedBase on PlacedCopies.moveIn AND
    // WorkingCopies.moveIn installs markTaskBase from request.resolvedBase on the receiving copy.
    const moveBare = scratch("inf-base-paired-move-bare-");
    const moveHome = scratch("inf-base-paired-move-home-");
    const moveRemote = scratch("inf-base-paired-move-remote-");
    git(moveBare, "init", "--bare", "--initial-branch=main", ".");
    git(moveHome, "init", "--initial-branch=main", ".");
    git(moveHome, "remote", "add", "origin", moveBare);
    writeFileSync(join(moveHome, "README.md"), "main\n");
    git(moveHome, "add", "README.md");
    git(
      moveHome,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "-m",
      "main",
    );
    git(moveHome, "push", "origin", "main");
    git(moveHome, "checkout", "-b", "release/2.x");
    writeFileSync(join(moveHome, "rel.txt"), "r2\n");
    git(moveHome, "add", "rel.txt");
    git(moveHome, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "r2");
    git(moveHome, "push", "origin", "release/2.x");
    const pairedReleaseSha = git(moveHome, "rev-parse", "HEAD");
    git(moveHome, "checkout", "-b", "inf/paired-move-1");
    writeFileSync(join(moveHome, "task.txt"), "work\n");
    git(moveHome, "add", "task.txt");
    git(
      moveHome,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "-m",
      "feat: paired move work",
    );
    const pairedMoveHead = git(moveHome, "rev-parse", "HEAD");
    const packPath = join(root, "paired-move.pack");
    const { pack } = await packWork(moveHome, "inf/paired-move-1", {}, packPath);

    const movedTask = seedTask(tasks, {
      id: "placed-move-1",
      title: "Paired move custom base",
      repoId: "repo-move-1",
      status: "queued",
      shape: { kind: "fix", base_branch: "release/2.x" },
    });
    stampResolvedBase(
      tasks,
      movedTask.id,
      tasks.get(movedTask.id),
      "release/2.x",
      pairedReleaseSha,
      false,
    );

    const moveReqs: Array<{ resolvedBase?: { branch: string; sha: string } }> = [];
    const updatedMover = new PlacedCopies({
      tasks,
      devices: {
        takesCurrentWork: () => true,
        version: () => ({ major: 15, changes: ["custom-base-branch"] }),
        sendFile: async () => {},
        ask: async (_id: string, channel: string, req: unknown) => {
          if (channel === "inf:session:source-file")
            return { file: "/remote/source", complete: true };
          const [first] = req as [
            { resolvedBase?: { branch: string; sha: string }; pack?: unknown },
          ];
          moveReqs.push(first);
          if (!first.pack) return { outcome: "need", have: [] };
          return { outcome: "ready", dir: "/remote/moved", branch: "inf/paired-move-1" };
        },
      } as unknown as ConstructorParameters<typeof PlacedCopies>[0]["devices"],
      paths,
      homeRepo: async () => moveHome,
      projectOrigin: () => "https://github.com/octo/meterlab.git",
      projects: () => ["repo-move-1"],
      deviceName: () => "Studio Mac",
      projectName: () => "meterlab",
      broadcastEvent: vi.fn(),
      now: () => 1_000,
      log: vi.fn(),
      closeThere: async () => {},
      copyRecordThere: async () => {},
    });
    const movedOut = await updatedMover.moveIn("dev-1", movedTask.id, "attempt-1", {
      repoId: "repo-move-1",
      head: pairedMoveHead,
      branch: "inf/paired-move-1",
      pack: packPath,
    });
    expect(movedOut).toEqual({ cwd: "/remote/moved", branch: "inf/paired-move-1" });
    expect(moveReqs).toHaveLength(2);
    expect(moveReqs[0]?.resolvedBase).toEqual({ branch: "release/2.x", sha: pairedReleaseSha });
    expect(moveReqs[1]?.resolvedBase).toEqual({ branch: "release/2.x", sha: pairedReleaseSha });

    // Receiving WorkingCopies.moveIn installs markTaskBase with the original starting SHA
    const remoteCopies = new WorkingCopies(moveRemote);
    const bundlePath = join(root, "paired-move.bundle");
    const bundled = await bundleRef(moveHome, "refs/heads/inf/paired-move-1", [], bundlePath);
    if (!bundled.bundle) throw new Error("expected bundle");
    const remoteProject = {
      local: "repo-move-1",
      base: { branch: "main", sha: git(moveHome, "rev-parse", "main") },
    };
    const readyMove = await remoteCopies.moveIn(
      {
        orderId: "move-in:placed-move-1:1",
        task: "placed-move-1",
        project: remoteProject,
        head: pairedMoveHead,
        branch: "inf/paired-move-1",
        bundle: { name: "paired-move.bundle", ...bundled.bundle },
        pack: { name: "paired-move.pack", ...pack },
        resolvedBase: { branch: "release/2.x", sha: pairedReleaseSha },
      },
      { bundle: bundlePath, pack: packPath },
      {},
    );
    expect(readyMove.outcome).toBe("ready");
    const remoteRepoDir = join(moveRemote, "repos", "local-repo-move-1");
    expect(await markedTaskBase(remoteRepoDir, "inf/paired-move-1")).toEqual({
      ref: "refs/remotes/origin/release/2.x",
      sha: pairedReleaseSha,
      branch: "release/2.x",
    });

    db.close();
  });
});

describe("Moves, reattached branches, routedReviewBase refusal, and base-branch hold", () => {
  it("restores starting base marks on already-home moved branches, preserves reattached branch wording, and refuses unreadable routedReviewBase", async () => {
    const bare = scratch("inf-base-move-bare-");
    const repo = scratch("inf-base-move-repo-");
    const worktrees = scratch("inf-base-move-wt-");
    git(bare, "init", "--bare", "--initial-branch=main", ".");
    git(repo, "init", "--initial-branch=main", ".");
    git(repo, "remote", "add", "origin", bare);
    writeFileSync(join(repo, "README.md"), "main\n");
    git(repo, "add", "README.md");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "main");
    git(repo, "push", "origin", "main");

    git(repo, "checkout", "-b", "release/2.x");
    writeFileSync(join(repo, "release.txt"), "r2\n");
    git(repo, "add", "release.txt");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "r2");
    git(repo, "push", "origin", "release/2.x");
    const releaseSha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "main");

    const ws = new WorkspaceService(appPathsFor(worktrees));
    // Create branch, then remove worktree to test reattaching an existing branch
    const created = await ws.createTaskWorktree(
      "reattach-1",
      repo,
      undefined,
      undefined,
      "inf/reattach-1",
      "release/2.x",
    );
    writeFileSync(join(created.cwd, "work.txt"), "work\n");
    git(created.cwd, "add", "work.txt");
    git(
      created.cwd,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "-m",
      "feat: work",
    );
    const taskHead = git(created.cwd, "rev-parse", "HEAD");
    git(repo, "worktree", "remove", "--force", created.cwd);

    // Reattaching keeps main's timeline wording (acquired.base.ref === branch) while
    // recoveredBase still carries the original starting SHA and branch name.
    const reattached = await ws.createTaskWorktree(
      "reattach-1",
      repo,
      undefined,
      undefined,
      "inf/reattach-1",
      "release/2.x",
    );
    expect(reattached.acquired?.base.ref).toBe("inf/reattach-1");
    expect(reattached.recoveredBase).toEqual({
      ref: "refs/remotes/origin/release/2.x",
      sha: releaseSha,
      branch: "release/2.x",
    });

    // Simulate a branch already brought home without base marks (e.g. out-of-reach move):
    // prepareMovedHomeWorktree (TaskMoves' home path) creates the worktree without refusing
    // and restores the original resolved_base SHA (not taskHead).
    git(repo, "branch", "inf/moved-1", taskHead);
    expect(await markedTaskBase(repo, "inf/moved-1")).toBeUndefined();
    const movedCopy = await prepareMovedHomeWorktree(
      ws,
      "moved-1",
      {
        shape: { resolved_base: { branch: "release/2.x", sha: releaseSha } },
      } as Parameters<typeof prepareMovedHomeWorktree>[2],
      { repoDir: repo, head: taskHead, branch: "inf/moved-1" },
    );
    expect(movedCopy.branch).toBe("inf/moved-1");
    expect(await markedTaskBase(repo, "inf/moved-1")).toEqual({
      ref: "refs/remotes/origin/release/2.x",
      sha: releaseSha,
      branch: "release/2.x",
    });
    expect(await ws.routedReviewBase(repo, "inf/moved-1")).toBe("refs/remotes/origin/release/2.x");

    // When both upstream and local tracking ref are gone, routedReviewBase refuses instead of falling back to main.
    git(bare, "branch", "-D", "release/2.x");
    git(repo, "update-ref", "-d", "refs/remotes/origin/release/2.x");
    await expect(ws.routedReviewBase(repo, "inf/moved-1")).rejects.toThrow(
      /release\/2\.x.*could not be read/i,
    );
  });

  it("distinguishes first-mate unavailability from a declined base-branch ask and lets captain Start ask again", async () => {
    const root = scratch("inf-base-hold-");
    const db = openDatabase(root);
    const paths = appPathsFor(root);
    const tasks = new TaskService({ db });
    const repos = new RepoRegistry(db, paths.fleetDir);
    const repoDir = join(root, "repo");
    git(root, "init", "--initial-branch=main", repoDir);
    git(repoDir, "config", "user.name", "Test");
    git(repoDir, "config", "user.email", "test@localhost");
    git(repoDir, "commit", "--allow-empty", "-m", "chore: init");
    git(repoDir, "remote", "add", "origin", "https://github.com/octo/hold-repo.git");
    const { repo } = await repos.setup({ kind: "adopt", path: repoDir });
    repos.configure(repo.id, { delivery: "direct-pr", askBaseBranch: true });
    const task = seedTask(tasks, {
      id: "hold-1",
      title: "Ask before start",
      repoId: repo.id,
      status: "queued",
      shape: { kind: "fix" },
    });

    let cannotReason: string | undefined = "first mate is paused";
    const notified: unknown[] = [];
    const core = {
      options: { tasks, repos, inbox: { allFor: () => [], inFlight: () => [] } },
      hooks: () => ({
        firstmateCannotAnswer: () => cannotReason,
        notifyOp: (payload: unknown) => {
          notified.push(payload);
          return notified.length;
        },
      }),
      now: () => 1_000,
      cards: new Map(),
      tasks: new Map(),
      starts: { dispatchQueuedTask: vi.fn(async () => {}) },
    } as unknown as ConstructorParameters<typeof HostOps>[0];
    const hostOps = new HostOps(core);

    const record = tasks.get(task.id);
    if (!record) throw new Error("expected seeded task");

    // 1. While first mate cannot answer: ready sweep holds without locking baseBranchHeld,
    // and captain Start refuses cleanly instead of claiming "is starting".
    expect(hostOps.askFirstmateForGo(record)).toBe(true);
    expect(notified).toHaveLength(0);
    expect(hostOps.startRefusal(record, "captain")).toMatch(/base branch choice/i);

    // 2. Once first mate returns: ready sweep DOES ask the first mate!
    cannotReason = undefined;
    expect(hostOps.askFirstmateForGo(record)).toBe(true);
    expect(notified).toHaveLength(1);

    // 3. After the first mate turn ends without recording a base choice, ready sweeps stay silent...
    (
      hostOps as unknown as { startPendingAsIs: (id: string, why: string) => void }
    ).startPendingAsIs(record.id, "turn ended");
    expect(hostOps.askFirstmateForGo(record)).toBe(true);
    expect(notified).toHaveLength(1);

    // 4. ...but captain pressing Start clears the silent hold and asks the first mate again!
    expect(hostOps.askFirstmateFirst(record)).toBe(true);
    expect(notified).toHaveLength(2);

    db.close();
  });
});
