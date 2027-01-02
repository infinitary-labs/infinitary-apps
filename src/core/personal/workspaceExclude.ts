import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { APP_GIT_IDENTITY, git, gitFolderOf } from "../workspace/git";

/**
 * Keeps the app's own files out of what the workspace tracks, so a backup of
 * the workspace carries the captain's panels and nothing the app writes back
 * at every start. The list lives in `.git/info/exclude`, which no push or
 * clone carries, so a restored workspace starts with the app's own seed.
 */

// i18n-exempt: a line in the workspace's own git exclude file, which the agents read and stay English
const COMMENT = "# Infinitary's own files: written back at every start, never backed up";

/** Adds each path to `.git/info/exclude`. */
export async function excludePaths(dir: string, paths: readonly string[]): Promise<void> {
  const file = join(await gitFolderOf(dir), "info", "exclude");
  const text = await readFile(file, "utf8").catch(() => "");
  const held = new Set(text.split("\n"));
  // A leading slash anchors the pattern to the workspace's top level.
  const wanted = paths.map((path) => `/${path}`).filter((line) => !held.has(line));
  if (wanted.length === 0) return;
  await mkdir(join(file, ".."), { recursive: true });
  const lead = text === "" || text.endsWith("\n") ? "" : "\n";
  const comment = held.has(COMMENT) ? "" : `${COMMENT}\n`;
  await writeFile(file, `${text}${lead}${comment}${wanted.join("\n")}\n`, "utf8");
}

/**
 * The paths among `paths` git ignores. A path git ignores cannot be staged
 * by name, so `git add -- <path>` exits 1 for the whole command.
 */
export async function ignoredAmong(dir: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  // Exit 1 says none is ignored, 0 lists the ones that are.
  const listed = await git(dir, ["check-ignore", "--stdin", "-z"], {
    input: `${paths.join("\0")}\0`,
    trim: false,
  }).catch((caught: unknown) => {
    if ((caught as { code?: number }).code === 1) return "";
    throw caught;
  });
  return new Set(listed.split("\0").filter(Boolean));
}

/**
 * Takes `paths` out of the tracked files in one app commit, leaving every
 * file on disk, and takes nothing else: the commit is built in a scratch
 * index from HEAD, so a panel someone staged and has not finished stays
 * staged and out of it (`--only` would not do, since it re-adds the files
 * it is given from disk). Runs where the workspace's other git writes do,
 * since it moves HEAD.
 */
export async function untrackPaths(
  dir: string,
  paths: readonly string[],
  message: string,
): Promise<void> {
  const head = await git(dir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]).catch(() => "");
  if (head) {
    const index = join(await gitFolderOf(dir), "untrack-index");
    const env = { GIT_INDEX_FILE: index };
    try {
      await git(dir, ["read-tree", "HEAD"], { env });
      await git(dir, ["rm", "-r", "--cached", "--ignore-unmatch", "-q", "--", ...paths], { env });
      const tree = await git(dir, ["write-tree"], { env });
      if (tree !== (await git(dir, ["rev-parse", "HEAD^{tree}"]))) {
        const commit = await git(dir, [
          ...APP_GIT_IDENTITY,
          "commit-tree",
          tree,
          "-p",
          head,
          "-m",
          message,
        ]);
        await git(dir, ["update-ref", "-m", `commit: ${message}`, "HEAD", commit, head]);
      }
    } finally {
      await rm(index, { force: true });
    }
  }
  // The real index drops the same paths, and only them.
  await git(dir, ["rm", "-r", "--cached", "--ignore-unmatch", "-q", "--", ...paths]);
}
