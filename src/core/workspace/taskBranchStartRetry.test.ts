/**
 * A branch mark write that meets a held `.git/config.lock` or a busy config
 * file waits briefly and writes again once.
 *
 * The per-process queue keeps several tasks arriving at one home from
 * colliding on a branch config write, but a helper process, a second app
 * instance or the person's own git can still hold the lock and fail the
 * write at once instead of waiting, so the queued mark and unmark writes
 * carry one bounded retry for the lock and busy errors. The lock is
 * transient, so one retry is enough: a write that meets it again gives up
 * and says so, and a config failure that is not a held lock is never
 * retried.
 */

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "./git";
import { markTaskBranch, taskOfBranch, unmarkTaskBranch } from "./taskBranches";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Every mark write the product asks for is counted and still run, so the
// bounded retry can be seen making its one extra attempt.
vi.mock("./git", async (importOriginal) => {
  const real = await importOriginal<typeof import("./git")>();
  return { ...real, git: vi.fn(real.git) };
});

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
  // Each case starts from clean mock state: an unconsumed one-shot must not
  // leak into the next case.
  vi.mocked(git).mockReset();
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
