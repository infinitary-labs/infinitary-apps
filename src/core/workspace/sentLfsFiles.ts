import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import type { LfsPointers } from "@shared/workCopies";
import { isAncestor } from "./changeReading";
import { git } from "./git";

/**
 * Git LFS files of a commit the home sent (docs/helper/landing-branch-on-other-computers.md):
 * its bundle holds their pointers alone, and the project's origin may not
 * have their content either, since the merge that brought them never went
 * there. Git LFS then fails the whole checkout.
 */

/** Git LFS downloads what the origin has and leaves each other file's pointer in its place. */
const KEEP_POINTERS = { GIT_LFS_SKIP_DOWNLOAD_ERRORS: "1" };

/** The most file names an answer carries; the rest are counted. */
const NAMED = 20;
/** Every pointer is shorter (Git LFS's own specification). */
const POINTER_BYTES = 1024;
// i18n-exempt: the first words of every pointer file, read and never shown
const POINTER_START = "version https://git-lfs.github.com/spec/";

/**
 * What a checkout of `start` in `repo` runs with. Only a start that holds the
 * commit the home sent goes on past a failed download: any other has every
 * file at its origin, where a failure is one to hear of.
 */
export async function checkoutEnv(
  repo: string,
  start: string,
  sent: string | null | undefined,
): Promise<NodeJS.ProcessEnv> {
  return sent && start && (await isAncestor(repo, sent, start)) ? KEEP_POINTERS : {};
}

/**
 * The Git LFS files whose pointers stand in the working copy in place of
 * their content; undefined with none, and where no Git LFS is set up, which
 * leaves every pointer as it is.
 */
export async function lfsPointersIn(cwd: string): Promise<LfsPointers | undefined> {
  const filter = await git(cwd, [
    "config",
    "--get-regexp",
    "^filter\\.lfs\\.(process|smudge)$",
  ]).catch(() => "");
  if (!filter) return undefined;
  const tracked = await git(cwd, ["ls-files", "-z", "--", ":(attr:filter=lfs)"], { trim: false });
  const files: string[] = [];
  let count = 0;
  for (const name of new Set(tracked.split("\0").filter(Boolean))) {
    if (!(await isPointer(join(cwd, name)))) continue;
    count += 1;
    if (files.length < NAMED) files.push(name);
  }
  return count ? { count, files } : undefined;
}

async function isPointer(file: string): Promise<boolean> {
  // A link in the project can name a pipe or a device, whose opening never ends.
  const stats = await lstat(file).catch(() => undefined);
  if (!stats?.isFile() || stats.size > POINTER_BYTES) return false;
  const handle = await open(file, "r").catch(() => undefined);
  if (!handle) return false;
  try {
    const start = Buffer.alloc(POINTER_START.length);
    await handle.read(start, 0, start.length, 0);
    return start.toString("utf8") === POINTER_START;
  } finally {
    await handle.close();
  }
}
