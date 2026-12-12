import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { leasedRebase, RebaseRefused } from "./leasedRebase";

vi.setConfig({ testTimeout: 15_000 });

// Intent: the captain's choice, "Automatically rebase task branches only if they still match
// the approved version": a behind branch is rebased and updated only at the checked head, and
// nothing is written when the branch moved, is not behind or does not rebase cleanly.
const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.test",
    },
  }).trim();

function project() {
  const root = scratchDir("infinitary-leased-rebase-");
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  mkdirSync(remote);
  run(remote, "init", "--bare", "--initial-branch=main", "-q");
  run(root, "clone", "-q", remote, work);
  const commit = (file: string, text: string) => {
    writeFileSync(join(work, file), text);
    run(work, "add", file);
    run(work, "commit", "-q", "-m", `add ${file}`);
  };
  commit("a.txt", "a\n");
  run(work, "push", "-q", "origin", "HEAD:main");
  run(work, "checkout", "-q", "-b", "inf/work");
  commit("work.txt", "work\n");
  run(work, "push", "-q", "origin", "inf/work");
  const head = run(work, "rev-parse", "HEAD");
  run(work, "checkout", "-q", "main");
  return {
    work,
    remote,
    head,
    commit,
    advanceMain: (text = "m\n") => {
      commit("m.txt", text);
      run(work, "push", "-q", "origin", "main");
    },
  };
}

describe("a behind branch's leased rebase", () => {
  it("updates the branch at the checked head onto the target and leaves the folder's branches alone", async () => {
    const p = project();
    p.advanceMain();
    const before = run(p.work, "rev-parse", "main");
    const { headSha } = await leasedRebase({
      repoDir: p.work,
      branch: "inf/work",
      base: "main",
      expectedHead: p.head,
    });
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(headSha);
    expect(headSha).not.toBe(p.head);
    expect(run(p.remote, "merge-base", "--is-ancestor", "main", "inf/work") ?? "").toBe("");
    expect(run(p.work, "rev-parse", "main")).toBe(before);
    expect(run(p.work, "for-each-ref", "refs/infinitary")).toBe("");
    expect(run(p.work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("writes nothing when the branch moved since the checked head", async () => {
    const p = project();
    p.advanceMain();
    run(p.work, "checkout", "-q", "inf/work");
    p.commit("late.txt", "late\n");
    run(p.work, "push", "-q", "origin", "inf/work");
    const moved = run(p.remote, "rev-parse", "inf/work");
    await expect(
      leasedRebase({ repoDir: p.work, branch: "inf/work", base: "main", expectedHead: p.head }),
    ).rejects.toThrow(RebaseRefused);
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(moved);
  });

  it("writes nothing when the branch is not behind", async () => {
    const p = project();
    await expect(
      leasedRebase({ repoDir: p.work, branch: "inf/work", base: "main", expectedHead: p.head }),
    ).rejects.toThrow("not behind");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });

  it("writes nothing and leaves no rebase half-done when the branch does not rebase cleanly", async () => {
    const p = project();
    p.advanceMain("conflict\n");
    run(p.work, "checkout", "-q", "inf/work");
    // The same file in both, so the rebase stops.
    p.commit("m.txt", "other\n");
    run(p.work, "push", "-q", "origin", "inf/work");
    const head = run(p.work, "rev-parse", "HEAD");
    await expect(
      leasedRebase({ repoDir: p.work, branch: "inf/work", base: "main", expectedHead: head }),
    ).rejects.toThrow("does not rebase");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(head);
    expect(run(p.work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("writes nothing when the approval's last look refuses right before the push", async () => {
    const p = project();
    p.advanceMain();
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        beforeWrite: () => "the approval was withdrawn",
      }),
    ).rejects.toThrow("the approval was withdrawn");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });

  it("never touches the project folder: no refs, no worktree, no hooks", async () => {
    const p = project();
    p.advanceMain();
    const refs = run(p.work, "for-each-ref");
    const hook = join(p.work, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    await leasedRebase({
      repoDir: p.work,
      branch: "inf/work",
      base: "main",
      expectedHead: p.head,
    });
    expect(run(p.work, "for-each-ref")).toBe(refs);
    expect(run(p.work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("answers a refused push as nothing written when a read shows the branch unchanged", async () => {
    const p = project();
    p.advanceMain();
    const hook = join(p.remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    await expect(
      leasedRebase({ repoDir: p.work, branch: "inf/work", base: "main", expectedHead: p.head }),
    ).rejects.toThrow(RebaseRefused);
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });
});
