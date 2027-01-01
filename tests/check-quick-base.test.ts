import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { baseRef, changeBase } from "../scripts/check-changed.ts";
import { checkSteps } from "../scripts/check-quick.ts";
import { batchedProject } from "./helpers/batchedProject.ts";

function contributionWorktree() {
  const { root, git, main, own } = batchedProject();
  const branch = "inf/contribution";
  const remote = `infinitary-${branch}`;
  const upstream = join(root, "upstream.git");
  git("init", "-q", "--bare", "-b", "trunk", upstream);
  git("remote", "add", remote, upstream);
  git("config", `remote.${remote}.followRemoteHEAD`, "never");
  git("checkout", "-q", "--detach", main);
  const base = own("src/core/upstream.ts");
  git("push", "-q", remote, "HEAD:refs/heads/trunk", `${main}:refs/heads/main`);
  const head = own("src/core/contribution.ts");
  const cwd = join(root, "contribution");
  git("worktree", "add", "-q", "-b", branch, cwd, head);
  const work = (...args: string[]) => git("-C", cwd, ...args);
  work("config", `branch.${branch}.remote`, remote);
  work("config", `branch.${branch}.merge`, `refs/heads/${branch}`);
  work("fetch", "-q");
  return { base, cwd, branch, main, remote, work, prefix: `refs/remotes/${remote}/`, upstream };
}

describe("the shared check base in a contribution worktree", () => {
  it.each(["cached", "declared"] as const)(
    "uses the %s default branch without changing refs",
    (headSource) => {
      const { base, cwd, prefix, remote, upstream, work } = contributionWorktree();
      const mainRef = `${prefix}trunk`;
      if (headSource === "cached") {
        work("symbolic-ref", `${prefix}HEAD`, mainRef);
        work("remote", "set-url", remote, join(upstream, "offline.git"));
      }
      const refs = () => work("for-each-ref", "--format=%(refname) %(objectname) %(symref)");
      const before = refs();

      const read = changeBase(cwd);
      expect(read).toEqual({ base, mainRef });
      expect(work("diff", "--name-only", read.base)).toBe("src/core/contribution.ts");
      expect(refs()).toBe(before);

      const steps = checkSteps({ ...read, touched: [], generators: [], committed: true }).flat();
      expect(steps.find(({ label }) => label === "size headroom")?.args).toEqual([
        "scripts/file-sizes.ts",
        "--headroom",
        "--base",
        base,
      ]);
      expect(steps.find(({ label }) => label === "release note")?.args).toEqual([
        "scripts/release-notes-change.sh",
        mainRef,
        base,
      ]);
    },
  );

  it("uses the task default for the merge-base-only readers too", () => {
    const { base, cwd, prefix, work } = contributionWorktree();
    work("symbolic-ref", `${prefix}HEAD`, `${prefix}trunk`);
    expect(baseRef(cwd)).toBe(base);
  });

  it("refuses a missing task tracking ref rather than checking against stale origin", () => {
    const { cwd, prefix, work } = contributionWorktree();
    work("update-ref", "-d", `${prefix}trunk`);
    expect(() => changeBase(cwd)).toThrow(/Cannot read the default-branch tracking ref/);
  });
});

describe("the shared check base without a saved task remote", () => {
  it("keeps origin as the base for a branch tracking a contributor's fork", () => {
    const { cwd, branch, main, upstream, work } = contributionWorktree();
    work("remote", "add", "fork", upstream);
    work("fetch", "-q", "fork");
    work("config", `branch.${branch}.remote`, "fork");
    expect(changeBase(cwd)).toEqual({ base: main });
  });

  it("keeps origin as the base when a fork pull request tracks a remote URL", () => {
    const { cwd, branch, main, upstream, work } = contributionWorktree();
    work("config", `branch.${branch}.remote`, pathToFileURL(upstream).href);
    expect(changeBase(cwd)).toEqual({ base: main });
  });
});
