import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseBranchRefusal, effectiveBaseBranch } from "@shared/baseBranch";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FakeForge,
  insertDirectPrTask,
  setup as setupPrCi,
} from "../../../tests/helpers/prCiHarness";
import { guardApiWrite } from "../forge/apiWriteGuard";
import { handOffShape } from "../orchestrator/workShape";
import { appPathsFor } from "../paths";
import { PlacedCopies } from "../placed/placedCopies";
import { openDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "./repoRegistry";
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
    expect(baseBranchRefusal("-bad")).toMatch(/start with "-"/);
    expect(baseBranchRefusal("refs/heads/main")).toMatch(/without "refs\/"/);
    expect(baseBranchRefusal("a..b")).toMatch(/not a valid git branch name/);
    expect(baseBranchRefusal("a//b")).toMatch(/invalid slash/);
    expect(baseBranchRefusal("bad branch")).toMatch(/does not allow/);
    expect(baseBranchRefusal("foo.lock")).toMatch(/not a valid git branch name/);
  });

  it("prefers per-task base_branch over repository workingBranch and default", () => {
    expect(
      effectiveBaseBranch({ shape: { base_branch: "release/2.x" } }, { workingBranch: "staging" }),
    ).toBe("release/2.x");
    expect(effectiveBaseBranch({ shape: {} }, { workingBranch: "staging" })).toBe("staging");
    expect(effectiveBaseBranch({ shape: {} }, {})).toBeUndefined();
  });
});

describe("project-level workingBranch and askBaseBranch settings", () => {
  it("persists, clears, validates, and guards personal workspace in RepoRegistry", async () => {
    const root = scratch("inf-base-reg-");
    const db = openDatabase(root);
    const paths = appPathsFor(root);
    const registry = new RepoRegistry(db, paths.fleetDir);
    const repoDir = join(root, "app");
    git(root, "init", "--initial-branch=main", repoDir);
    git(repoDir, "config", "user.name", "Test");
    git(repoDir, "config", "user.email", "test@localhost");
    git(repoDir, "commit", "--allow-empty", "-m", "chore: init");

    const { repo } = await registry.setup({ kind: "adopt", path: repoDir });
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
    expect(() => registry.configure(repo.id, { workingBranch: "-invalid" })).toThrow(
      /start with "-"/,
    );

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

    // Named task 1 with fork pushOrigin still fetches upstream release/2.x
    const ws1 = await workspace.createTaskWorktree(
      "task-rel-1",
      clone,
      undefined,
      { origin: upstream, pushOrigin: fork },
      "inf/rel-one",
      "release/2.x",
    );
    expect(git(ws1.cwd, "rev-parse", "HEAD")).toBe(upstreamReleaseSha);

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
  it("validates base_branch, rejects branch_from + base_branch together, and allows pre-start edits", () => {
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

    db.close();
  });
});

describe("ChangePublication custom base branch delivery", () => {
  it("opens PR targeting custom base_branch, refuses mismatched existing PR, and excludes release-only teammate commits from range", async () => {
    const forge = new FakeForge({ kind: "github" });
    forge.change = null;
    const opened: Array<{ branch: string; base?: string }> = [];
    const origOpen = forge.openChange.bind(forge);
    forge.openChange = async (input) => {
      opened.push({ branch: input.branch, base: input.base });
      return origOpen(input);
    };
    const { tasks, repos, service } = setupPrCi({ forge });
    await insertDirectPrTask(tasks, repos, {
      shape: { kind: "fix", base_branch: "release/2.x" },
    });
    const task = tasks.get("ab12cd34");
    if (!task) throw new Error("expected seeded task");
    const repo = task.repoId ? repos.get(task.repoId) : undefined;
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

    const out = await service.publication.open(task.id, {
      title: "fix(base): apply release fix",
      body: "Targets release/2.x",
    });
    expect(out).not.toMatch(/cannot|refused/i);
    expect(opened).toEqual([{ branch: task.branch, base: "release/2.x" }]);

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

    // Older paired computer without custom-base-branch is refused
    const older = makeCopies([]);
    await expect(
      older.prepare("dev-1", task.id, "repo-1", undefined, "inf/placed-1", "release/2.x"),
    ).rejects.toThrow(/Studio Mac must be updated.*release\/2\.x/);

    // Updated paired computer receives baseBranch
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

    db.close();
  });
});
