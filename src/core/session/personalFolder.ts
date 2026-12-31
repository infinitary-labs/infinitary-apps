import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { access, constants, readdir, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { PersonalSourceRefusalWhy } from "@shared/personalSource";
import { OWN_FOLDER_PREFIX } from "../claude/claudeTranscript";
import type { ProjectInstructions } from "./projectResources";

/**
 * A Claude account's personal source other than Home
 * (docs/personal-resources.md, "A folder for an account"): a Claude Code
 * folder such as `~/.claude-work`. The reader takes from it what Claude
 * Code reads from such a folder for its user memory, skills and plugins, and
 * nothing else of it.
 */

/** What Claude Code keeps in a folder besides what a crewmate may read: a login, a history, conversations. */
const NEVER_READ_FILES: ReadonlySet<string> = new Set([
  ".credentials.json",
  ".claude.json",
  "history.jsonl",
]);
const NEVER_READ_FOLDERS: ReadonlySet<string> = new Set(["projects", "sessions"]);

/** The names a skill's or plugin's listing leaves out of a folder source's files. */
export const FOLDER_NEVER_SENT: ReadonlySet<string> = new Set([
  ...NEVER_READ_FILES,
  ...NEVER_READ_FOLDERS,
]);

/** Claude Code's import depth: a file imports a file, five times over. */
export const IMPORT_DEPTH = 5;

/** Whether `path` is a file of a login or a conversation, whatever the import or link names it. */
export function neverRead(path: string, folder?: string): boolean {
  if (NEVER_READ_FILES.has(basename(path))) return true;
  if (folder === undefined) return false;
  const inside = relativeTo(folder, path);
  return inside !== undefined && NEVER_READ_FOLDERS.has(inside.split(sep)[0] ?? "");
}

/**
 * Whether what `path` leads to, links followed, is a file of a login or a
 * conversation: the check every read, listing, copy and link of a source's
 * files makes on the target, so a link under an innocent name changes nothing.
 */
export function neverReadTarget(path: string, folder: string): boolean {
  return neverRead(realOf(path), realOf(folder));
}

function relativeTo(root: string, path: string): string | undefined {
  const base = root.endsWith(sep) ? root : root + sep;
  return path.startsWith(base) ? path.slice(base.length) : undefined;
}

/**
 * The `@path` imports in an instruction file, as Claude Code finds them: a
 * word that starts with `@` after the start of a line or a space, outside
 * code fences and code spans.
 */
export function importsOf(text: string): string[] {
  const found: string[] = [];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const plain = line.replace(/`[^`]*`/g, " ");
    for (const match of plain.matchAll(/(?:^|\s)@(\S+)/g)) {
      const path = (match[1] ?? "").replace(/[.,;:!?)\]]+$/, "");
      if (path.length > 0) found.push(path);
    }
  }
  return found;
}

/**
 * The folder's `CLAUDE.md` with the files it imports, as Claude Code loads
 * them: relative paths from the importing file, `~` for `home`, five levels
 * deep, each file at most `limit` bytes and the whole at most `limit`, a file
 * once, and none of a login's or a conversation's files, whatever name leads
 * to them. The text is the file and then each imported file under a line
 * naming where it came from.
 */
export function folderInstructions(
  folder: string,
  home: string,
  textOf: (path: string) => string | undefined,
  limit: number,
): ProjectInstructions | undefined {
  const path = join(folder, "CLAUDE.md");
  const main = neverReadTarget(path, folder) ? undefined : textOf(path);
  if (main === undefined) return undefined;
  const seen = new Set<string>([realOf(path)]);
  const parts = [main];
  let bytes = Buffer.byteLength(main);
  const walk = (text: string, from: string, depth: number) => {
    if (depth >= IMPORT_DEPTH) return;
    for (const named of importsOf(text)) {
      const target = named.startsWith("~/")
        ? join(home, named.slice(2))
        : isAbsolute(named)
          ? named
          : resolve(dirname(from), named);
      const real = realOf(target);
      if (seen.has(real) || neverRead(real, realOf(folder)) || neverRead(target)) continue;
      const body = textOf(real);
      if (body === undefined) continue;
      // i18n-exempt: served to a model, never shown to a person
      const part = `# Imported from ${real}\n\n${body}`;
      // The two newlines that join it to the text before count as well.
      const added = Buffer.byteLength(part) + 2;
      if (bytes + added > limit) continue;
      seen.add(real);
      bytes += added;
      parts.push(part);
      walk(body, real, depth + 1);
    }
  };
  walk(main, path, 0);
  return { path, content: parts.join("\n\n") };
}

/** `path` with its links followed; throws where it leads nowhere. */
export const realPath = (path: string): string => realpathSync(path);

function realOf(path: string): string {
  try {
    return realPath(path);
  } catch {
    return path;
  }
}

/**
 * Whether a skill folder is the source folder or one above it, which a link
 * can make it: its files would then include the login beside them.
 */
export function holdsFolder(skillDir: string, folder: string): boolean {
  const skill = realOf(skillDir);
  const source = realOf(folder);
  return source === skill || source.startsWith(skill.endsWith(sep) ? skill : skill + sep);
}

/** The folder's skills live beside its `CLAUDE.md`, as Claude Code keeps them. */
export const folderSkillsDir = (folder: string) => join(folder, "skills");

/** Why a folder cannot be an account's source: the line the choice says. */
export type PersonalSourceRefusal = Exclude<PersonalSourceRefusalWhy, "not-claude">;

/**
 * Checks a folder named as an account's personal source, as the choice
 * does: it exists, is a folder, can be read, holds at least a `CLAUDE.md`,
 * `skills` or `plugins`, and is not an account's own folder in Infinitary,
 * which keeps a login and conversations alone. Answers the folder as it is
 * on disk, or why not.
 */
export async function checkPersonalSource(
  folder: string,
): Promise<{ ok: true; folder: string } | { ok: false; why: PersonalSourceRefusal }> {
  if (!isAbsolute(folder)) return { ok: false, why: "not-absolute" };
  const named = await stat(folder).catch(() => undefined);
  if (!named) return { ok: false, why: "missing" };
  if (!named.isDirectory()) return { ok: false, why: "not-a-folder" };
  const real = realOf(folder);
  if (
    basename(real).startsWith(OWN_FOLDER_PREFIX) ||
    basename(folder).startsWith(OWN_FOLDER_PREFIX)
  )
    return { ok: false, why: "login-folder" };
  try {
    await access(real, constants.R_OK | constants.X_OK);
    await readdir(real);
  } catch {
    return { ok: false, why: "unreadable" };
  }
  const holds = async (name: string, kind: "isFile" | "isDirectory") => {
    const entry = await stat(join(real, name)).catch(() => undefined);
    return entry?.[kind]() === true;
  };
  const found = await Promise.all([
    holds("CLAUDE.md", "isFile"),
    holds("skills", "isDirectory"),
    holds("plugins", "isDirectory"),
  ]);
  if (!found.some(Boolean)) return { ok: false, why: "nothing-to-read" };
  return { ok: true, folder: real };
}

/**
 * What a set kept for this folder is called on every computer: the same
 * folder gives the same key, which is a name and never a path.
 */
export function sourceKey(folder: string): string {
  return `f-${createHash("sha256").update(folder).digest("hex").slice(0, 16)}`;
}
