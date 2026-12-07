/** @journey-area src/core/forge/providers/github/ */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join } from "node:path";
import { hostEnv } from "../../src/core/hostEnv";
import type { StubMerge } from "./githubStubTypes";

export function gitHubStubHistory(bare: string) {
  const env = hostEnv({
    GIT_CONFIG_COUNT: undefined,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_AUTHOR_NAME: "GitHub Fixture",
    GIT_AUTHOR_EMAIL: "forge@example.test",
    GIT_COMMITTER_NAME: "GitHub Fixture",
    GIT_COMMITTER_EMAIL: "forge@example.test",
  });
  const argsIn = (dir: string, args: string[]) => [
    "-C",
    dir,
    "-c",
    `core.hooksPath=${devNull}`,
    "-c",
    "commit.gpgSign=false",
    "-c",
    "core.editor=false",
    ...args,
  ];
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", argsIn(dir, args), {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const tryGit = (dir: string, ...args: string[]) => {
    const result = spawnSync("git", argsIn(dir, args), { env, stdio: "pipe" });
    if (result.error) throw result.error;
    if (result.signal) throw new Error(`Disposable Git was interrupted by ${result.signal}`);
    return result.status === 0;
  };
  if (git(bare, "rev-parse", "--is-bare-repository") !== "true")
    throw new Error("GitHub fixture history needs a disposable bare Git repository");

  const head = (branch: string) =>
    git(bare, "show-ref", "--verify", "--hash", `refs/heads/${branch}`);

  function apply(target: string, merge: StubMerge): { sha: string } | { message: string } {
    const before = head(target);
    const scratch = mkdtempSync(join(dirname(bare), "github-merge-"));
    const work = join(scratch, "work");
    let added = false;
    let after: string;
    try {
      git(
        bare,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        work,
        merge.method === "rebase" ? merge.sha : before,
      );
      added = true;
      const words = ["-m", merge.title, ...(merge.message ? ["-m", merge.message] : [])];
      const applied =
        merge.method === "rebase"
          ? tryGit(
              work,
              "rebase",
              "--force-rebase",
              "--no-update-refs",
              "--reapply-cherry-picks",
              "--empty=keep",
              before,
            )
          : merge.method === "merge"
            ? tryGit(work, "merge", "--no-ff", ...words, merge.sha)
            : merge.method === "squash" &&
              tryGit(work, "merge", "--squash", merge.sha) &&
              tryGit(work, "commit", ...words);
      if (!applied) return { message: `Disposable Git could not apply the ${merge.method} merge` };
      after = git(work, "rev-parse", "HEAD");
    } finally {
      try {
        if (added) git(bare, "worktree", "remove", "--force", work);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    if (after === before) return { message: "The target branch already holds the change" };
    // Compare-and-swap the target only after Git has produced the complete history.
    if (!tryGit(bare, "update-ref", `refs/heads/${target}`, after, before))
      return { message: "Base branch was modified. Review and try the merge again." };
    return { sha: after };
  }

  return { head, apply };
}
