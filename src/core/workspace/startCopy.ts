import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { saidPart } from "@shared/i18n/said";
import { SaidError } from "@shared/i18n/saidError";
import { kindAt } from "../files/noFollow";
import { noteAt } from "./copyNote";
import { git, gitFolderOf, withWorktreeFiles } from "./git";
import { gitPath, writeOver } from "./linkFiles";
import { folderAtCopy, holds } from "./ownCopy";
import { taskCloneAt } from "./taskCloneFile";
import { COPY_MARK_PREFIX, copyMarkFor } from "./workspaceRefs";
import { worktreeAdmin } from "./worktreeLink";

export function refuseUnconfirmedCopy(cwd: string): never {
  throw new SaidError(saidPart("projectsCopyUnconfirmed", { copy: cwd }));
}

type StartCopy = Parameters<typeof folderAtCopy>[0];

/** A task's mark need not name its current project, and Git follows a forward link without its backlink. */
export async function belongsAtStart(
  copy: StartCopy,
  unmarked?: "check-at-start",
): Promise<boolean> {
  const { cwd, repoDir, taskId } = copy;
  try {
    if ((await kindAt(cwd)) !== "folder") return false;
    const pointer = join(cwd, ".git");
    const kind = await kindAt(pointer);
    if (kind === "folder") {
      const clone = taskCloneAt(cwd);
      if (clone?.taskId !== taskId || (await realpath(clone.repoDir)) !== (await realpath(repoDir)))
        return false;
    } else {
      if (kind !== "file") return false;
      const common = await gitFolderOf(repoDir);
      const entry = await worktreeAdmin(cwd);
      if (!entry || dirname(await realpath(entry)) !== join(common, "worktrees")) return false;
      const back = (await readFile(join(entry, "gitdir"), "utf8")).trim();
      const shared = (await readFile(join(entry, "commondir"), "utf8")).trim();
      if (!back || !shared || (await realpath(resolve(entry, back))) !== (await realpath(pointer)))
        return false;
      if ((await realpath(resolve(entry, shared))) !== common) return false;
    }
    return (await folderAtCopy(copy, unmarked)) === "own";
  } catch {
    return false;
  }
}

/** Only the noted copy's reciprocal Git links can be repaired, before a prune forgets its index. */
export async function reconnectAtStart({ cwd, repoDir, taskId, branch }: StartCopy): Promise<void> {
  if (basename(cwd) !== taskId || basename(dirname(cwd)) !== "worktrees") return;
  if ((await noteAt(cwd, taskId)) !== "own") return;
  await withWorktreeFiles(repoDir, "worktree-reconnect", async (common) => {
    const path = await realpath(cwd);
    const data = dirname(dirname(path));
    const pointer = join(path, ".git");
    if (path !== join(data, "worktrees", taskId) || /[\r\n]/.test(path + common)) return;
    const admin = await worktreeAdmin(path);
    if (!admin) return;
    const entry = join(common, "worktrees", basename(admin));
    if ((await kindAt(entry)) !== "folder" || (await realpath(entry)) !== entry) return;
    const back = join(entry, "gitdir");
    const [listed, pointed] = await Promise.all([lstat(back), lstat(pointer)]);
    if (!listed.isFile() || listed.nlink !== 1 || !pointed.isFile() || pointed.nlink !== 1) return;
    const link = (await readFile(back, "utf8")).trim();
    if (!link) return;
    const former = resolve(entry, link);
    if (former === pointer) return;
    const formerData = dirname(dirname(dirname(former)));
    if (former !== join(formerData, "worktrees", taskId, ".git") || (await kindAt(formerData)))
      return;
    const oldEntry = holds(data, entry) ? join(formerData, relative(data, entry)) : entry;
    if (admin !== entry && admin !== oldEntry) return;
    const shared = (await readFile(join(entry, "commondir"), "utf8")).trim();
    if (!shared || resolve(entry, shared) !== common) return;
    if ((await readFile(join(entry, "HEAD"), "utf8")).trim() !== `ref: refs/heads/${branch}`)
      return;
    const marks = await git(repoDir, [
      "--git-dir",
      entry,
      "for-each-ref",
      "--format=%(refname)",
      COPY_MARK_PREFIX,
    ]);
    if (marks !== copyMarkFor(taskId) || (await noteAt(path, taskId)) !== "own") return;
    // The note names the pointer's inode. Keep it, and leave the old backlink until the pointer is ready.
    if (admin !== entry) writeOver(pointer, Buffer.from(`gitdir: ${gitPath(entry)}\n`));
    writeOver(back, Buffer.from(`${gitPath(pointer)}\n`));
  });
}
