import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_GIT_IDENTITY, git, REMOTE_TIMEOUT_MS } from "../workspace/git";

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
  movedDuring: (branch: string, why: string) =>
    `${branch} moved while it was rebased, so nothing was written: ${why}`,
  noOrigin: (branch: string) => `the project folder names no origin to read ${branch} from`,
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

/** What a rebase or its push runs without: the project's hooks and any prompt for a password. */
const ISOLATED = ["-c", "core.hooksPath=/dev/null"];

/**
 * Rebase a branch onto its target in a scratch repository and update it where
 * the project lives with a lease on `expectedHead`: the host's own ref check
 * refuses the update when the branch moved, so a push made after the approval
 * is never rewritten. The project's folder is only asked where origin is;
 * that address is read once and used for the fetch, the push and the read
 * back, so nothing after it can name another destination, and the work, its
 * refs and the hooks of the project's folder never take part. The branch is
 * read from there first, so an origin that is not the request's source
 * proves nothing and refuses. `beforeWrite` is the approval's last look,
 * run after everything that can fail locally and right before the push; an
 * answer refuses with nothing sent.
 */
export async function leasedRebase(input: {
  repoDir: string;
  branch: string;
  base: string;
  expectedHead: string;
  beforeWrite?: () => string | undefined;
}): Promise<{ headSha: string }> {
  const { repoDir, branch, base, expectedHead } = input;
  const dir = await mkdtemp(join(tmpdir(), "infinitary-rebase-"));
  try {
    const url = (await git(repoDir, ["remote", "get-url", "origin"]).catch(() => "")).trim();
    if (!url) throw new RebaseRefused(WORDS.noOrigin(branch));
    const ref = `refs/heads/${branch}`;
    await git(dir, ["init", "--quiet"]);
    await git(
      dir,
      [
        ...ISOLATED,
        "fetch",
        "--quiet",
        "--no-tags",
        url,
        `+${ref}:refs/rebase/head`,
        `+refs/heads/${base}:refs/rebase/base`,
      ],
      { timeoutMs: REMOTE_TIMEOUT_MS },
    ).catch((caught: unknown) => {
      throw new RebaseRefused(WORDS.unread(branch, base, message(caught)));
    });
    if ((await git(dir, ["rev-parse", "refs/rebase/head"])).trim() !== expectedHead)
      throw new RebaseRefused(WORDS.moved(branch));
    const behind = await git(dir, [
      "merge-base",
      "--is-ancestor",
      "refs/rebase/base",
      expectedHead,
    ]).then(
      () => false,
      () => true,
    );
    if (!behind) throw new RebaseRefused(WORDS.notBehind(branch, base));
    await git(dir, [...ISOLATED, "checkout", "--quiet", "--detach", expectedHead]);
    try {
      await git(dir, [...ISOLATED, ...APP_GIT_IDENTITY, "rebase", "--quiet", "refs/rebase/base"]);
    } catch (caught) {
      throw new RebaseRefused(WORDS.conflicts(branch, base, message(caught)));
    }
    const headSha = (await git(dir, ["rev-parse", "HEAD"])).trim();
    const refused = input.beforeWrite?.();
    if (refused) throw new RebaseRefused(refused);
    try {
      await git(
        dir,
        [
          ...ISOLATED,
          "push",
          "--quiet",
          "--no-verify",
          `--force-with-lease=${ref}:${expectedHead}`,
          url,
          `${headSha}:${ref}`,
        ],
        { timeoutMs: REMOTE_TIMEOUT_MS },
      );
    } catch (caught) {
      // Only a read says whether the update landed; nothing is written again.
      const there = await git(dir, ["ls-remote", url, ref], { timeoutMs: REMOTE_TIMEOUT_MS }).then(
        (out) => out.trim().split(/\s+/)[0] || undefined,
        () => undefined,
      );
      if (there === headSha) return { headSha };
      if (there !== undefined) throw new RebaseRefused(WORDS.movedDuring(branch, message(caught)));
      throw new RebaseUncertain(WORDS.unknown(branch));
    }
    return { headSha };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}
