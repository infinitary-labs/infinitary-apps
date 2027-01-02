import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import type { LfsPointers } from "@shared/workCopies";
import { reviewDiffBase, seededReviewBase } from "./changeReading";
import { git, NO_LAZY_FETCH } from "./git";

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
 * Whether `start` holds work the home sent that no branch of the origin has.
 * The repository says so, whoever asks for the checkout: a task's first
 * start, a review's, a moved task's and a copy made again all stop at the
 * same file. A project with no origin is not one: nothing there can say
 * which of its files were ever anywhere but the home.
 */
async function holdsUnpushedWork(repo: string, start: string): Promise<boolean> {
  const sent = await seededReviewBase(repo, start);
  if (!sent || !(await reviewDiffBase(repo)).startsWith("refs/remotes/")) return false;
  const held = await git(repo, ["merge-base", sent, start], { env: NO_LAZY_FETCH });
  const unpushed = ["rev-list", "--max-count=1", held, "--not", "--remotes=origin"];
  return Boolean(await git(repo, unpushed, { env: NO_LAZY_FETCH }));
}

/**
 * What a checkout of `start` in `repo` runs with: it goes on past a failed
 * download only where the origin may never have had the file. Anywhere else
 * a failure is one to hear of.
 */
export async function checkoutEnv(repo: string, start: string): Promise<NodeJS.ProcessEnv> {
  return (await holdsUnpushedWork(repo, start)) ? KEEP_POINTERS : {};
}

/**
 * The Git LFS files whose pointers stand in the working copy in place of
 * their content, where a checkout may have left them (`checkoutEnv`);
 * undefined with none, and where no Git LFS is set up, which leaves every
 * pointer as it is.
 */
export async function lfsPointersIn(cwd: string): Promise<LfsPointers | undefined> {
  const filter = await git(cwd, [
    "config",
    "--get-regexp",
    "^filter\\.lfs\\.(process|smudge)$",
  ]).catch(() => "");
  if (!filter || !(await holdsUnpushedWork(cwd, "HEAD"))) return undefined;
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
