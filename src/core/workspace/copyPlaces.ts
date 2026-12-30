import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { kindAt } from "../files/noFollow";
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

export async function copyMarkOf(copy: LinkedCopy, expected: CopyMark) {
  try {
    const file = join(copy.entry, COPY_MARK);
    const kind = await kindAt(file);
    if (kind === undefined) return "missing";
    if (kind !== "file") return "other";
    const mark = markSchema.parse(JSON.parse(await readFile(file, "utf8")));
    return mark.task === expected.task &&
      (await realpath(mark.path)) === expected.path &&
      (await realpath(mark.data)) === expected.data
      ? "current"
      : "other";
  } catch {
    return "other";
  }
}

export async function writeCopyMark(copy: LinkedCopy, mark: CopyMark): Promise<void> {
  const beside = join(copy.entry, COPYING_MARK);
  // A quit during the write leaves an unmarked copy, not a torn ownership record.
  await rm(beside, { force: true });
  await writeFile(beside, `${JSON.stringify(mark)}\n`, { flag: "wx", mode: 0o600 });
  await rename(beside, join(copy.entry, COPY_MARK));
}

export async function forgetCopyMark(copy: LinkedCopy): Promise<void> {
  for (const file of COPY_MARK_FILES) await rm(join(copy.entry, file), { force: true });
}
