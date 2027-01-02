import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";

/** The run owns these paths even after a worker removes its scratch directories. */
export const RUN_ROOT_ENV = "INFINITARY_TEST_RUN_ROOT";
export const SCRATCH_FOLDERS_FILE = ".scratch-folders.jsonl";
export const SCRATCH_REMOVALS_FILE = ".scratch-removals.jsonl";

/** One removal asked of a folder in the run's root: when it ended, and why it failed, if it did. */
export type ScratchRemoval = { name: string; at: number; error?: string };

/** The computer's own clock, kept before a test can stand one in for it. */
const now = Date.now;

/** One append per directory, shared by the run's workers, including short socket paths. */
export function recordScratchFolder(dir: string): void {
  const root = process.env[RUN_ROOT_ENV];
  if (!root || dir === root || dir.startsWith(`${root}${sep}`)) return;
  // The root already covers its own scratch. Resolve external paths while
  // they exist: /tmp becomes /private/tmp on a Mac, and an unlinked holder
  // still names that real spelling.
  appendFileSync(join(root, SCRATCH_FOLDERS_FILE), `${JSON.stringify(realpathSync(dir))}\n`);
}

export function readScratchFolders(root: string): string[] {
  return readLines<string>(join(root, SCRATCH_FOLDERS_FILE));
}

/**
 * Notes that a folder of the run's root was removed, or why it was not. A
 * folder there at the run's end was then either never removed, or made again.
 */
export function recordScratchRemoval(dir: string, error?: unknown): void {
  const root = process.env[RUN_ROOT_ENV];
  if (!root || dirname(dir) !== root) return;
  const removal: ScratchRemoval = {
    name: basename(dir),
    at: now(),
    ...(error === undefined ? {} : { error: String(error) }),
  };
  try {
    appendFileSync(join(root, SCRATCH_REMOVALS_FILE), `${JSON.stringify(removal)}\n`);
  } catch (failure) {
    // A journey's worker can end after its run has removed the whole root.
    if ((failure as NodeJS.ErrnoException).code !== "ENOENT") throw failure;
  }
}

export function readScratchRemovals(root: string): ScratchRemoval[] {
  return readLines<ScratchRemoval>(join(root, SCRATCH_REMOVALS_FILE));
}

function readLines<T>(file: string): T[] {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
