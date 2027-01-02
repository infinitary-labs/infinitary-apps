import { git } from "../workspace/git";

/** One push may take a while on a first backup; a stalled one ends and says so. */
export const PUSH_LIMIT_MS = 10 * 60 * 1000;

/** The workspace's main as a commit id; undefined before its first commit. */
export async function mainCommit(dir: string): Promise<string | undefined> {
  return git(dir, ["rev-parse", "--verify", "-q", "refs/heads/main^{commit}"]).then(
    (sha) => sha.trim() || undefined,
    () => undefined,
  );
}

/** The workspace's first commit, which a workspace made anew does not share. */
export async function rootCommit(dir: string): Promise<string | undefined> {
  const roots = await git(dir, ["rev-list", "--max-parents=0", "refs/heads/main"]).catch(() => "");
  return roots.split("\n").filter(Boolean).sort()[0];
}

/**
 * The backup's one push: main's commit id to the install's branch, by
 * address. Naming the address writes no remote and no local ref, and a push
 * that would rewind the branch is refused by the remote, never forced.
 */
export async function pushCommit(
  dir: string,
  address: string,
  commit: string,
  branch: string,
  signal?: AbortSignal,
  limitMs = PUSH_LIMIT_MS,
): Promise<void> {
  // `limitMs`, not `timeoutMs`: only it ends git with GitTookTooLong, which reads as a time-out.
  await git(dir, ["push", address, `${commit}:${branch}`], { limitMs, signal });
}
