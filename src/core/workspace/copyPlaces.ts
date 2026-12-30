import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { kindAt } from "../files/noFollow";
import { gitPath, writeOver } from "./linkFiles";
import { sameOrInside } from "./repoFolders";
import { worktreeAdmin } from "./worktreeLink";

export const COPY_MARK = "infinitary-copy.json";
const COPYING_MARK = `${COPY_MARK}.writing`;
export const COPY_MARK_FILES = [COPY_MARK, COPYING_MARK];

const markSchema = z.strictObject({
  task: z.string().min(1),
  path: z.string().refine(isAbsolute),
  data: z.string().refine(isAbsolute),
});
type CopyMark = z.infer<typeof markSchema>;

export type LinkedCopy = { path: string; entry: string };

/** Check both Git links before reading or writing anything in the administrative entry. */
export async function linkedCopyAt(cwd: string, common: string): Promise<LinkedCopy | null> {
  try {
    if ((await kindAt(cwd)) !== "folder" || (await kindAt(join(cwd, ".git"))) !== "file")
      return null;
    const admin = await worktreeAdmin(cwd);
    if (!admin || (await kindAt(admin)) !== "folder") return null;
    const entry = await realpath(admin);
    if (dirname(entry) !== join(common, "worktrees")) return null;
    const path = await realpath(cwd);
    const [back, shared] = await Promise.all([
      readFile(join(entry, "gitdir"), "utf8"),
      readFile(join(entry, "commondir"), "utf8"),
    ]);
    if (!back.trim() || !shared.trim()) return null;
    if ((await realpath(resolve(entry, back.trim()))) !== join(path, ".git")) return null;
    if ((await realpath(resolve(entry, shared.trim()))) !== common) return null;
    return { entry, path };
  } catch {
    return null;
  }
}

async function readCopyMark(entry: string): Promise<CopyMark | "missing" | "other"> {
  try {
    const file = join(entry, COPY_MARK);
    const kind = await kindAt(file);
    if (kind === undefined) return "missing";
    if (kind !== "file") return "other";
    return markSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return "other";
  }
}

export async function copyMarkOf(copy: LinkedCopy, expected: CopyMark) {
  const mark = await readCopyMark(copy.entry);
  if (typeof mark === "string") return mark;
  try {
    return mark.task === expected.task &&
      (await realpath(mark.path)) === expected.path &&
      (await realpath(mark.data)) === expected.data
      ? "current"
      : "other";
  } catch {
    return "other";
  }
}

export type RelocatedCopy = { entry: string; mark: CopyMark };

// Git persists this token so the next prune can recognize only an app-owned lock left by a stop.
export const RELOCATION_PRUNE_LOCK = "infinitary:relocation-prune:v1\n";

async function relocatedCopies(entries: readonly string[]): Promise<RelocatedCopy[]> {
  const waiting: RelocatedCopy[] = [];
  for (const entry of entries) {
    const mark = await readCopyMark(entry);
    if (typeof mark !== "string" && managedLocation(mark)) {
      // An unreadable old path is enough to keep an index, but not to release it.
      const oldData = await kindAt(mark.data).catch(() => undefined);
      if (!oldData) waiting.push({ entry, mark });
    }
  }
  return waiting;
}

/** The caller holds the Git worktree turn. A Git lock protects an entry without changing what prune does to the rest. */
export async function pruneAroundRelocatedCopies<T>(
  common: string,
  prune: () => Promise<T>,
  prepare?: (waiting: readonly RelocatedCopy[]) => Promise<string | undefined>,
): Promise<T> {
  const folder = join(common, "worktrees");
  if ((await kindAt(folder)) !== "folder") return prune();
  const entries = (await readdir(folder, { withFileTypes: true }))
    .filter((item) => item.isDirectory())
    .map((item) => join(folder, item.name));
  let waiting = await relocatedCopies(entries);
  const releasable = waiting.length > 0 && prepare ? await prepare(waiting) : undefined;
  if (waiting.length > 0 && prepare) waiting = await relocatedCopies(entries);
  const keep = new Set(
    waiting.filter(({ entry }) => entry !== releasable).map(({ entry }) => entry),
  );
  const held: string[] = [];
  try {
    for (const entry of entries) {
      const lock = join(entry, "locked");
      if (!keep.has(entry)) {
        // A stopped prune may have left our lock on a copy since reconnected or needed for a fresh start.
        await dropPruneLock(lock);
      } else {
        try {
          await writeFile(lock, RELOCATION_PRUNE_LOCK, { flag: "wx" });
          held.push(lock);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
          if (await isPruneLock(lock)) held.push(lock);
        }
      }
    }
    return await prune();
  } finally {
    await Promise.all(held.map(dropPruneLock));
  }
}

async function isPruneLock(file: string): Promise<boolean> {
  return (
    (await kindAt(file)) === "file" && (await readFile(file, "utf8")) === RELOCATION_PRUNE_LOCK
  );
}

async function dropPruneLock(file: string): Promise<void> {
  if (await isPruneLock(file)) await rm(file, { force: true });
}

export async function entryStillNamesTaskCopy(
  copy: RelocatedCopy,
  branch: string,
  newPath: string,
): Promise<boolean> {
  const oldDataGone = await kindAt(copy.mark.data).then(
    (kind) => !kind,
    () => false,
  );
  if (!oldDataGone) return false;
  const head = join(copy.entry, "HEAD");
  const gitdir = join(copy.entry, "gitdir");
  if ((await kindAt(head)) !== "file" || (await kindAt(gitdir)) !== "file") return false;
  const link = (await readFile(gitdir, "utf8")).trim();
  if (!link || (await readFile(head, "utf8")).trim() !== `ref: refs/heads/${branch}`) return false;
  return Boolean(taskCopyLinkTarget(copy.entry, link, copy.mark.path, newPath));
}

function taskCopyLinkTarget(
  entry: string,
  link: string,
  oldPath: string,
  newPath: string,
): string | null {
  if (!link) return null;
  // A relative backlink moves with the repository when both sit inside the old app data.
  const target = resolve(entry, link);
  return target === join(oldPath, ".git") || target === join(newPath, ".git") ? target : null;
}

function managedLocation(mark: CopyMark): boolean {
  return (
    mark.task !== "." &&
    mark.task !== ".." &&
    basename(mark.task) === mark.task &&
    mark.path === join(mark.data, "worktrees", mark.task)
  );
}

/** Repairs one verified copy under the caller's worktree-file turn; Git's repair command also rewrites unrelated entries. */
export async function repairRelocatedCopy(
  expected: CopyMark,
  common: string,
  branch: string,
): Promise<void> {
  const { path, task, data } = expected;
  if (path !== join(data, "worktrees", task) || /[\r\n]/.test(path + common)) return;
  const pointer = join(path, ".git");
  if ((await kindAt(pointer)) !== "file") return;
  const admin = await worktreeAdmin(path);
  if (!admin) return;
  const entry = join(common, "worktrees", basename(admin));
  if (dirname(entry) !== join(common, "worktrees") || (await kindAt(entry)) !== "folder") return;
  if ((await realpath(entry)) !== entry) return;
  const mark = await readCopyMark(entry);
  if (typeof mark === "string" || mark.task !== task || mark.data === data) return;
  if (!managedLocation(mark)) return;

  const oldEntry = sameOrInside(entry, data) ? join(mark.data, relative(data, entry)) : entry;
  const from = resolve(admin);
  if (from !== entry && from !== oldEntry) return;
  const back = join(entry, "gitdir");
  const shared = join(entry, "commondir");
  const head = join(entry, "HEAD");
  if ((await kindAt(shared)) !== "file" || (await kindAt(head)) !== "file") return;
  if ((await kindAt(back)) !== "file") return;
  if ((await readFile(head, "utf8")).trim() !== `ref: refs/heads/${branch}`) return;
  const commonLink = (await readFile(shared, "utf8")).trim();
  if (!commonLink || resolve(entry, commonLink) !== common) return;
  const [listed, pointed] = await Promise.all([lstat(back), lstat(pointer)]);
  if (!listed.isFile() || listed.nlink !== 1 || !pointed.isFile() || pointed.nlink !== 1) return;
  const backLink = (await readFile(back, "utf8")).trim();
  const target = taskCopyLinkTarget(entry, backLink, mark.path, path);
  if (!target) return;
  if (await kindAt(mark.data)) return;

  // Either link can already be current when a previous start stopped before renewing the mark.
  if (target !== pointer) writeOver(back, Buffer.from(`${gitPath(pointer)}\n`));
  if (from !== entry) writeOver(pointer, Buffer.from(`gitdir: ${gitPath(entry)}\n`));
  const linked = await linkedCopyAt(path, common);
  if (linked?.entry === entry) await writeCopyMark(linked, expected);
}

export async function writeCopyMark(copy: LinkedCopy, mark: CopyMark): Promise<void> {
  const beside = join(copy.entry, COPYING_MARK);
  // A quit during the write leaves the previous mark, or no mark on the first write.
  await rm(beside, { force: true });
  await writeFile(beside, `${JSON.stringify(mark)}\n`, { flag: "wx", mode: 0o600 });
  await rename(beside, join(copy.entry, COPY_MARK));
}

export async function forgetCopyMark(copy: LinkedCopy): Promise<void> {
  for (const file of COPY_MARK_FILES) await rm(join(copy.entry, file), { force: true });
}
