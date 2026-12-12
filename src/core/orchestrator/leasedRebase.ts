import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pushBatch } from "../batches/combine";
import { APP_GIT_IDENTITY, git } from "../workspace/git";

// i18n-exempt: every answer below is served to the crewmate in the merge answer, never shown to a person
const WORDS = {
  unread: (branch: string, base: string, why: string) =>
    `could not read ${branch} and ${base} from origin: ${why}`,
  moved: (branch: string) =>
    `${branch} is no longer at the checked version, so nothing was rebased`,
  notBehind: (branch: string, base: string) =>
    `${branch} is not behind ${base}, so nothing was rebased`,
  conflicts: (branch: string, base: string, why: string) =>
    `${branch} does not rebase onto ${base} cleanly: ${why}`,
  movedDuring: (branch: string) => `${branch} moved while it was rebased, so nothing was written`,
  unknown: (branch: string) =>
    `the update of ${branch} may have landed; read it again, never send it again`,
} as const;

/** The rebase did not run or did not land: nothing was written where the project lives. */
export class RebaseRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebaseRefused";
  }
}

/** The push may have landed: only a read of the branch can tell, and the rebase is never sent again. */
export class RebaseUncertain extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebaseUncertain";
  }
}

/**
 * Rebase a branch onto its target in a scratch checkout and update it where
 * the project lives with a lease on `expectedHead`: the update is refused
 * by the host's own ref check when the branch moved, so a push made after
 * the approval is never rewritten. The branch is read from the remote first,
 * so a project folder whose origin is not the request's source proves
 * nothing and refuses.
 */
export async function leasedRebase(input: {
  repoDir: string;
  branch: string;
  base: string;
  expectedHead: string;
}): Promise<{ headSha: string }> {
  const { repoDir, branch, base, expectedHead } = input;
  const scratchRef = `refs/infinitary/rebase/${process.pid}-${Date.now()}`;
  const headRef = `${scratchRef}/head`;
  const baseRef = `${scratchRef}/base`;
  const dir = await mkdtemp(join(tmpdir(), "infinitary-rebase-"));
  let added = false;
  try {
    await git(repoDir, [
      "fetch",
      "--quiet",
      "origin",
      `+refs/heads/${branch}:${headRef}`,
      `+refs/heads/${base}:${baseRef}`,
    ]).catch((caught: unknown) => {
      throw new RebaseRefused(WORDS.unread(branch, base, message(caught)));
    });
    if ((await git(repoDir, ["rev-parse", headRef])).trim() !== expectedHead)
      throw new RebaseRefused(WORDS.moved(branch));
    const behind = await git(repoDir, ["merge-base", "--is-ancestor", baseRef, expectedHead]).then(
      () => false,
      () => true,
    );
    if (!behind) throw new RebaseRefused(WORDS.notBehind(branch, base));
    await git(repoDir, ["worktree", "add", "--quiet", "--detach", dir, expectedHead]);
    added = true;
    try {
      await git(dir, [...APP_GIT_IDENTITY, "rebase", "--quiet", "--no-verify", baseRef]);
    } catch (caught) {
      await git(dir, ["rebase", "--abort"]).catch(() => undefined);
      throw new RebaseRefused(WORDS.conflicts(branch, base, message(caught)));
    }
    const headSha = (await git(dir, ["rev-parse", "HEAD"])).trim();
    try {
      await pushBatch({ repoDir: dir, branch, head: headSha, expected: expectedHead });
    } catch (caught) {
      const there = await git(repoDir, ["ls-remote", "origin", `refs/heads/${branch}`]).then(
        (out) => out.trim().split(/\s+/)[0] || undefined,
        () => undefined,
      );
      if (there === headSha) return { headSha };
      if (there === expectedHead || /stale info|rejected/i.test(message(caught)))
        throw new RebaseRefused(WORDS.movedDuring(branch));
      throw new RebaseUncertain(WORDS.unknown(branch));
    }
    return { headSha };
  } finally {
    if (added) await git(repoDir, ["worktree", "remove", "--force", dir]).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    for (const ref of [headRef, baseRef])
      await git(repoDir, ["update-ref", "-d", ref]).catch(() => undefined);
  }
}

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}
