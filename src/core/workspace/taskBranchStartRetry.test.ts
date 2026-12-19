/**
 * A failed start keeps the branch name it chose, and a mark write that meets
 * a held `.git/config.lock` writes again once.
 *
 * The bug this guards (ATLA-25's loop): the mark used to be written only
 * after `worktree add`, so a start that failed between them left a branch
 * no mark could see; the next retry computed a name one character longer
 * and the host refused it against the leftover worktree, forever. The mark
 * now goes down before the branch is made, the failure path unmarks only
 * when this attempt never created the branch, and the queued mark/unmark
 * writes carry one bounded retry for the lock and busy errors the
 * per-process queue cannot cover.
 */

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import { git } from "./git";
import { markTaskBranch, taskOfBranch, unmarkTaskBranch } from "./taskBranches";

// Real git chains here, and the file is not about the utility-QoS clamp.
vi.setConfig({ testTimeout: 15_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Every mark write the product asks for is counted and still run, so the
// bounded retry can be seen making its one extra attempt.
vi.mock("./git", async (importOriginal) => {
  const real = await importOriginal<typeof import("./git")>();
  return { ...real, git: vi.fn(real.git) };
});

// The regression case fails the mark only once the branch exists, the way
// the field failure did; every other call writes for real.
vi.mock("./taskBranches", async (importOriginal) => {
  const real = await importOriginal<typeof import("./taskBranches")>();
  return { ...real, markTaskBranch: vi.fn(real.markTaskBranch) };
});

const realMarks = await vi.importActual<typeof import("./taskBranches")>("./taskBranches");

const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];

/** A throwaway project, made outside the product's git so only the test's own calls are counted. */
function project(): string {
  const folder = scratchDir("infinitary-mark-retry-");
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", folder, ...IDENTITY, ...args], { encoding: "utf8" });
  run("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(folder, "README.md"), "# Marks\n");
  run("add", "README.md");
  run("commit", "--quiet", "-m", "docs: add the readme");
  return folder;
}

/** Git's own words when another writer holds `.git/config.lock`, as ATLA-25 hit. */
const BUSY = Object.assign(new Error("Command failed: git config"), {
  code: 255,
  stderr: "error: could not lock config file .git/config: File exists",
});

/** The product's config writes that set one branch's mark, reads and unmarks excluded. */
const markWrites = (branch: string) =>
  vi
    .mocked(git)
    .mock.calls.filter(
      ([, args]) => args[0] === "config" && args[1] === `branch.${branch}.infinitaryTask`,
    ).length;

/** The product's config writes that take one branch's mark off. */
const unmarkWrites = (branch: string) =>
  vi
    .mocked(git)
    .mock.calls.filter(
      ([, args]) =>
        args[0] === "config" &&
        args[1] === "--unset-all" &&
        args[2] === `branch.${branch}.infinitaryTask`,
    ).length;

afterEach(() => {
  // Each case starts from clean mock state: an unconsumed one-shot from a
  // case whose retry does not exist (the un-fixed code) must not leak into
  // the next case.
  vi.mocked(git).mockReset();
  vi.mocked(markTaskBranch).mockImplementation(realMarks.markTaskBranch);
});

describe("the queued mark writes", () => {
  it("writes a mark again once when the first attempt met a held config lock", async () => {
    const folder = project();
    vi.mocked(git).mockImplementationOnce(async () => {
      throw BUSY;
    });
    await markTaskBranch(folder, "inf/retry-mark", "task-a1");
    expect(markWrites("inf/retry-mark")).toBe(2);
    expect(await taskOfBranch(folder, "inf/retry-mark")).toBe("task-a1");
  });

  it("takes a mark off again once when the first attempt met a held config lock", async () => {
    const folder = project();
    await markTaskBranch(folder, "inf/retry-unmark", "task-b1");
    vi.mocked(git).mockImplementationOnce(async () => {
      throw BUSY;
    });
    await unmarkTaskBranch(folder, "inf/retry-unmark");
    expect(unmarkWrites("inf/retry-unmark")).toBe(2);
    expect(await taskOfBranch(folder, "inf/retry-unmark")).toBe(null);
  });

  it("gives up after one retry when the lock stays held, and says so", async () => {
    const folder = project();
    vi.mocked(git)
      .mockImplementationOnce(async () => {
        throw BUSY;
      })
      .mockImplementationOnce(async () => {
        throw BUSY;
      });
    await expect(markTaskBranch(folder, "inf/retry-giveup", "task-c1")).rejects.toThrow(BUSY);
    expect(markWrites("inf/retry-giveup")).toBe(2);
    expect(await taskOfBranch(folder, "inf/retry-giveup")).toBe(null);
  });

  it("does not retry a config failure that is not a lock or a busy file", async () => {
    const folder = project();
    vi.mocked(git).mockImplementationOnce(async () => {
      throw new Error("fatal: bad config line 1 in .git/config");
    });
    await expect(markTaskBranch(folder, "inf/retry-noBusy", "task-d1")).rejects.toThrow(
      "fatal: bad config line 1",
    );
    expect(markWrites("inf/retry-noBusy")).toBe(1);
  });
});

describe("a failed start keeps the name it chose", () => {
  it("retries on the same branch through the matching worktree when the mark failed after the branch was made", async () => {
    const { paths, workspace } = await service();
    const repo = paths.defaultWorkspaceDir;
    const taskId = "retry1234";
    const named = { stem: "inf/retry-convergence", savedByAnother: () => false };
    // The name the first attempt computes: the stem plus the task id's first
    // four characters, the naming runbook's words.
    const expected = "inf/retry-convergence-retr";
    let failedTheMark = false;
    vi.mocked(markTaskBranch).mockImplementation(async (repoDir, branch, id) => {
      const exists = await git(repoDir, [
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]).then(
        () => true,
        () => false,
      );
      if (exists && !failedTheMark) {
        failedTheMark = true;
        throw new Error("error: could not write config file .git/config: Resource busy");
      }
      return realMarks.markTaskBranch(repoDir, branch, id);
    });

    await expect(
      workspace.createTaskWorktree(taskId, undefined, undefined, undefined, named),
    ).rejects.toThrow("Resource busy");

    const again = await workspace.createTaskWorktree(
      taskId,
      undefined,
      undefined,
      undefined,
      named,
    );
    expect(again.branch).toBe(expected);
    expect(again.cwd).toBe(join(paths.worktreesDir, taskId));
    // The matching-worktree reuse path answers without acquiring a tree.
    expect(again.acquired).toBeUndefined();
    expect(await git(again.cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(expected);
    expect(await taskOfBranch(repo, expected)).toBe(taskId);
  });
});
