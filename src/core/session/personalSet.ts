import { createHash } from "node:crypto";
import fs, {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { CONNECTION_MAX_FRAME_BYTES } from "@shared/connection";
import {
  carriedPluginEntries,
  type EnabledClaudePlugins,
  insidePlugin,
  PLUGIN_MANIFEST,
  PLUGIN_SET_ROOT,
  turnedOnClaudePlugins,
} from "../claude/claudePlugins";
import { INFINITARY_COMMAND } from "../integrations/commandWords";
import {
  PERSONAL_FILE_BYTES,
  PERSONAL_INSTRUCTION_FILES,
  personalResources,
} from "./personalResources";
import { skillFoldersAsync } from "./projectResources";

/**
 * The home's personal instructions and skills as one set (docs/personal-resources.md,
 * "One set, kept on each computer"): the instruction file the reader picks and
 * every file of each skill it lists, by their paths under the home folder, so
 * a computer that runs work keeps the same set under a folder of its own and
 * the same reader picks the same files there.
 */
export type PersonalFile = { path: string; data: Buffer; exec: boolean };

export type { PersonalVersion } from "@shared/personalSet";

/**
 * The bytes of one set, which travels whole in one order: half a frame, so
 * the base64 it rides in and the order around it still fit.
 */
export const PERSONAL_SET_BUDGET_BYTES = CONNECTION_MAX_FRAME_BYTES / 2;

/** A skill's own git folder is how it was fetched, not what it says. */
const NEVER_SENT: ReadonlySet<string> = new Set([".git"]);
/** A plugin's own packages are how it was installed, not what its skills say. */
const NEVER_SENT_FROM_PLUGINS: ReadonlySet<string> = new Set([".git", "node_modules"]);

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Paths in the set always use `/`, whatever the computer writes them with. */
const posix = (path: string) => path.split(sep).join("/");

/**
 * The set's fingerprint: the same files, by the same paths, the same bytes
 * and the same executable bit, give the same fingerprint on any computer.
 */
export function personalFingerprint(files: readonly PersonalFile[]): string {
  return fingerprintOf(files.map((file) => [file.path, sha(file.data), file.exec]));
}

function fingerprintOf(entries: [string, string, boolean][]): string {
  return sha(JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/**
 * A file of the set as it is listed, before anything reads it; a plugin's
 * file names its plugin's folder (`within`), which its read checks again.
 */
type Listed = {
  path: string;
  abs: string;
  exec: boolean;
  stamp: string;
  size: number;
  within?: string;
};

/**
 * Every regular file under a folder, following links, by its path from
 * `base`, listed by its size alone; once the listing passes `budget` bytes it
 * stops and answers `undefined`, so a skill too large to send (one holding
 * its own packages, say) is never read whole. With `within`, a plugin's
 * folder, an entry whose link leads outside it is left out, and a folder
 * is skipped only inside itself, so two paths to one folder both list it.
 */
function list(
  dir: string,
  base: string,
  out: Listed[],
  budget: number,
  seen: Set<string> = new Set(),
  skip: ReadonlySet<string> = NEVER_SENT,
  prefix = "",
  within?: string,
): number | undefined {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return 0;
  }
  // A link back up the tree is read once.
  if (seen.has(real)) return 0;
  seen.add(real);
  let bytes = 0;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return 0;
  }
  for (const name of names) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    if (within !== undefined && !insidePlugin(within, path)) continue;
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      const inside = list(path, base, out, budget - bytes, seen, skip, prefix, within);
      if (inside === undefined) return undefined;
      bytes += inside;
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > budget) return undefined;
      out.push({
        path: prefix + posix(relative(base, path)),
        abs: path,
        exec: (stat.mode & 0o111) !== 0,
        stamp: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.mode}`,
        size: stat.size,
        ...(within !== undefined ? { within } : {}),
      });
    }
  }
  // In a plugin, only a folder's own ancestors make a loop.
  if (within !== undefined) seen.delete(real);
  return bytes;
}

/**
 * A plugin's files that travel, by their paths under the set's plugin folder
 * for its id (`PLUGIN_SET_ROOT`), whatever version the home has: its
 * manifest, and every top-level entry but the parts that never reach a
 * crewmate (`carriedPluginEntries`). Undefined past `budget`.
 */
function listPlugin(
  plugin: { id: string; root: string },
  out: Listed[],
  budget: number,
  prefix = `${PLUGIN_SET_ROOT}/${plugin.id}/`,
): number | undefined {
  const own = Array.from(new Set([PLUGIN_MANIFEST, ...carriedPluginEntries(plugin.root)]));
  const listed: Listed[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const entry of own) {
    const path = join(plugin.root, entry);
    if (!insidePlugin(plugin.root, path)) continue;
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      const inside = list(
        path,
        plugin.root,
        listed,
        budget - bytes,
        seen,
        NEVER_SENT_FROM_PLUGINS,
        prefix,
        plugin.root,
      );
      if (inside === undefined) return undefined;
      bytes += inside;
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > budget) return undefined;
      listed.push({
        path: prefix + posix(entry),
        abs: path,
        exec: (stat.mode & 0o111) !== 0,
        stamp: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.mode}`,
        size: stat.size,
        within: plugin.root,
      });
    }
  }
  out.push(...listed);
  return bytes;
}

/**
 * A plugin's files a crewmate may read, by their paths inside it: the same
 * files the set carries, each inside the plugin's own folder, whatever its
 * links say (`stagePluginTrees`). Undefined for a plugin larger than the
 * whole set may be, which no computer could be sent either.
 */
export function pluginFiles(plugin: {
  id: string;
  root: string;
}): { path: string; abs: string; size: number }[] | undefined {
  const out: Listed[] = [];
  if (listPlugin(plugin, out, PERSONAL_SET_BUDGET_BYTES, "") === undefined) return undefined;
  return out.map(({ path, abs, size }) => ({ path, abs, size }));
}

/** How a plugin's file is opened: read alone, never through a last link. */
export const PLUGIN_FILE_OPEN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/** Where a plugin file's links lead, once that is checked to be inside the plugin `root`. */
export function pluginFileTarget(root: string, path: string): string {
  const own = realpathSync(path);
  if (!insidePlugin(root, own)) throw new Error(`${path} leads outside the plugin`);
  return own;
}

/**
 * That a handle opened on `own` holds the plugin's own regular file the
 * check named: the same file, no larger than its listing allowed, its path
 * still its own and inside the plugin.
 */
export function stillPluginFile(
  root: string,
  path: string,
  own: string,
  opened: Stats,
  size: number,
): void {
  const named = statSync(own);
  if (
    !opened.isFile() ||
    opened.size > size ||
    opened.ino !== named.ino ||
    opened.dev !== named.dev ||
    realpathSync(own) !== own ||
    !insidePlugin(root, own)
  )
    throw new Error(`${path} changed while it was read`);
}

/**
 * A plugin's file, read through a handle on the regular file its links lead
 * to once that file is checked to be the plugin's own, so a file an update
 * turns into a link outside the plugin after it was listed is never read.
 * At most the `size` its listing counted is read; a file that has grown
 * past it since is refused, so the set's budget holds.
 */
export function readPluginFile(
  root: string,
  path: string,
  size: number,
): { data: Buffer; mode: number } {
  const own = pluginFileTarget(root, path);
  const handle = openSync(own, PLUGIN_FILE_OPEN);
  try {
    const opened = fstatSync(handle);
    stillPluginFile(root, path, own, opened, size);
    // One byte past the listing tells a file that grew while it was read.
    const data = Buffer.alloc(size + 1);
    let read = 0;
    for (let got = 1; got > 0 && read < data.length; read += got)
      got = readSync(handle, data, read, data.length - read, read);
    return { data: withinListing(path, data, read, size), mode: opened.mode };
  } finally {
    closeSync(handle);
  }
}

/** The bytes read of a plugin's file, refused when there were more than its listing counted. */
export function withinListing(path: string, data: Buffer, read: number, size: number): Buffer {
  if (read > size) throw new Error(`${path} grew past its listed size while it was read`);
  return data.subarray(0, read);
}

/** A listed file's bytes: a plugin's through its checked read, anything else as it is. */
const readListed = (file: Listed): Buffer =>
  file.within !== undefined
    ? readPluginFile(file.within, file.abs, file.size).data
    : readFileSync(file.abs);

/**
 * The set as the reader would pick it from a home folder, listed and not yet
 * read: the instruction file's text, which the reader reads anyway, each
 * skill's files, then, with `plugins`, each turned-on plugin's files; a
 * skill or plugin that would take the set past its budget is left out whole
 * and named in `left`, so a large plugin never crowds out the person's own
 * skill folders.
 */
function listSet(
  home: string,
  enabled: EnabledClaudePlugins | undefined,
  extraBytes = 0,
): {
  instructions: PersonalFile | undefined;
  listed: Listed[];
  left: string[];
} {
  const read = personalResources(home, new Set(), { enabled });
  let bytes = extraBytes;
  let instructions: PersonalFile | undefined;
  if (read.instructions) {
    const data = Buffer.from(read.instructions.content, "utf8");
    instructions = { path: posix(relative(home, read.instructions.path)), data, exec: false };
    bytes += data.length;
  }
  const listed: Listed[] = [];
  const left: string[] = [];
  for (const skill of read.skills) {
    const own: Listed[] = [];
    const size = list(skill.dir, home, own, PERSONAL_SET_BUDGET_BYTES - bytes);
    if (size === undefined) {
      left.push(skill.name);
      continue;
    }
    listed.push(...own);
    bytes += size;
  }
  for (const plugin of read.plugins) {
    const size = listPlugin(plugin, listed, PERSONAL_SET_BUDGET_BYTES - bytes);
    if (size === undefined) left.push(plugin.id);
    else bytes += size;
  }
  return { instructions, listed, left };
}

/**
 * The extra files that fit the set's budget, in order, and their bytes: the
 * kept copies of the person's turned-on hooks go first, and one that does
 * not fit is not sent, so the computer stops the calls its hook covers.
 */
export function extraWithinBudget(extra: readonly PersonalFile[]): {
  files: PersonalFile[];
  bytes: number;
  left: string[];
} {
  const files: PersonalFile[] = [];
  const left: string[] = [];
  let bytes = 0;
  for (const file of extra) {
    if (bytes + file.data.length > PERSONAL_SET_BUDGET_BYTES) {
      left.push(file.path);
      continue;
    }
    files.push(file);
    bytes += file.data.length;
  }
  return { files, bytes, left };
}

const stampOf = (stat: Stats): string =>
  `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.mode}`;

/**
 * Each file's own fingerprint by what its listing saw (`Listed.stamp`), so
 * the home reads again only a file that changed since it last asked.
 */
export type PersonalDigests = Map<string, { stamp: string; sha: string; bytes?: number }>;

async function listAsync(
  dir: string,
  base: string,
  out: Listed[],
  budget: number,
  seen: Set<string> = new Set(),
  skip: ReadonlySet<string> = NEVER_SENT,
  prefix = "",
  within?: string,
): Promise<number | undefined> {
  let real: string;
  try {
    real = await fs.promises.realpath(dir);
  } catch {
    return 0;
  }
  if (seen.has(real)) return 0;
  seen.add(real);
  let bytes = 0;
  let names: string[];
  try {
    names = (await fs.promises.readdir(dir)).sort();
  } catch {
    return 0;
  }
  for (const name of names) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    if (within !== undefined && !insidePlugin(within, path)) continue;
    let stat: Stats;
    try {
      stat = await fs.promises.stat(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      const inside = await listAsync(path, base, out, budget - bytes, seen, skip, prefix, within);
      if (inside === undefined) return undefined;
      bytes += inside;
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > budget) return undefined;
      out.push({
        path: prefix + posix(relative(base, path)),
        abs: path,
        exec: (stat.mode & 0o111) !== 0,
        stamp: stampOf(stat),
        size: stat.size,
        ...(within !== undefined ? { within } : {}),
      });
    }
  }
  if (within !== undefined) seen.delete(real);
  return bytes;
}

async function listPluginAsync(
  plugin: { id: string; root: string },
  out: Listed[],
  budget: number,
  prefix = `${PLUGIN_SET_ROOT}/${plugin.id}/`,
): Promise<number | undefined> {
  const own = Array.from(new Set([PLUGIN_MANIFEST, ...carriedPluginEntries(plugin.root)]));
  const listed: Listed[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const entry of own) {
    const path = join(plugin.root, entry);
    if (!insidePlugin(plugin.root, path)) continue;
    let stat: Stats;
    try {
      stat = await fs.promises.stat(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      const inside = await listAsync(
        path,
        plugin.root,
        listed,
        budget - bytes,
        seen,
        NEVER_SENT_FROM_PLUGINS,
        prefix,
        plugin.root,
      );
      if (inside === undefined) return undefined;
      bytes += inside;
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (bytes > budget) return undefined;
      listed.push({
        path: prefix + posix(entry),
        abs: path,
        exec: (stat.mode & 0o111) !== 0,
        stamp: stampOf(stat),
        size: stat.size,
        within: plugin.root,
      });
    }
  }
  out.push(...listed);
  return bytes;
}

async function readPluginFileAsync(
  root: string,
  path: string,
  size: number,
): Promise<{ data: Buffer; mode: number }> {
  const own = await fs.promises.realpath(path);
  if (!insidePlugin(root, own)) throw new Error(`${path} leads outside the plugin`);
  const handle = await fs.promises.open(own, PLUGIN_FILE_OPEN);
  try {
    const opened = await handle.stat();
    const named = await fs.promises.stat(own);
    if (
      !opened.isFile() ||
      opened.size > size ||
      opened.ino !== named.ino ||
      opened.dev !== named.dev ||
      (await fs.promises.realpath(own)) !== own ||
      !insidePlugin(root, own)
    )
      throw new Error(`${path} changed while it was read`);
    const data = Buffer.alloc(size + 1);
    let read = 0;
    while (read < data.length) {
      const { bytesRead } = await handle.read(data, read, data.length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { data: withinListing(path, data, read, size), mode: opened.mode };
  } finally {
    await handle.close();
  }
}

const readListedAsync = async (file: Listed): Promise<Buffer> =>
  file.within !== undefined
    ? (await readPluginFileAsync(file.within, file.abs, file.size)).data
    : fs.promises.readFile(file.abs);

async function isSkillFile(dir: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(join(dir, "SKILL.md"));
    return stat.isFile() && stat.size <= PERSONAL_FILE_BYTES;
  } catch {
    return false;
  }
}

/**
 * The home's set's fingerprint now, running off the main thread and reading
 * only the files whose listing stamp (`mtimeMs`, `size`, etc.) changed since
 * `digests` saw them; `digests` keeps what it read for next time.
 * `enabled` is the plugin setting the home read (`claudePlugins.ts`); without
 * it, the set carries no plugin.
 */
export async function personalSetVersion(
  home: string,
  digests: PersonalDigests,
  enabled: EnabledClaudePlugins | undefined,
  extra: readonly PersonalFile[] = [],
): Promise<{ version: string; files: number; left: string[] }> {
  const fit = extraWithinBudget(extra);
  let bytes = fit.bytes;
  const entries: [string, string, boolean][] = fit.files.map((file) => [
    file.path,
    sha(file.data),
    file.exec,
  ]);
  const kept = new Set<string>();

  for (const name of PERSONAL_INSTRUCTION_FILES) {
    const abs = join(home, name);
    let stat: Stats;
    try {
      stat = await fs.promises.stat(abs);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > PERSONAL_FILE_BYTES) continue;
    const stamp = stampOf(stat);
    const existing = digests.get(abs);
    let resolved: { stamp: string; sha: string; bytes: number };
    if (existing?.stamp === stamp && existing.bytes !== undefined) {
      resolved = { stamp, sha: existing.sha, bytes: existing.bytes };
    } else {
      let raw: string;
      try {
        raw = await fs.promises.readFile(abs, "utf8");
      } catch {
        continue;
      }
      const data = Buffer.from(raw.replace(/^\uFEFF/, ""), "utf8");
      resolved = { stamp, sha: sha(data), bytes: data.length };
      digests.set(abs, resolved);
    }
    kept.add(abs);
    entries.push([posix(relative(home, abs)), resolved.sha, false]);
    bytes += resolved.bytes;
    break;
  }

  const listed: Listed[] = [];
  const skillsLeft: string[] = [];
  const folders = await skillFoldersAsync([
    join(home, ".agents", "skills"),
    join(home, ".claude", "skills"),
  ]);
  const skillNames: string[] = [];
  for (const skill of folders.filter((s) => s.name !== INFINITARY_COMMAND).slice(0, 256)) {
    if (!(await isSkillFile(skill.dir))) continue;
    skillNames.push(skill.name);
    const own: Listed[] = [];
    const size = await listAsync(skill.dir, home, own, PERSONAL_SET_BUDGET_BYTES - bytes);
    if (size === undefined) {
      skillsLeft.push(skill.name);
      continue;
    }
    listed.push(...own);
    bytes += size;
  }

  if (enabled) {
    const taken = new Set([INFINITARY_COMMAND, ...skillNames]);
    for (const plugin of turnedOnClaudePlugins(home, enabled)) {
      const ownSkills: { name: string; dir: string }[] = [];
      for (const skill of plugin.skills) {
        if (taken.has(skill.name)) continue;
        if (!(await isSkillFile(skill.dir))) continue;
        taken.add(skill.name);
        ownSkills.push(skill);
      }
      if (ownSkills.length === 0) continue;
      const size = await listPluginAsync(plugin, listed, PERSONAL_SET_BUDGET_BYTES - bytes);
      if (size === undefined) skillsLeft.push(plugin.id);
      else bytes += size;
    }
  }

  const left = [...fit.left, ...skillsLeft];
  for (const file of listed) {
    kept.add(file.abs);
    let known = digests.get(file.abs);
    if (known?.stamp !== file.stamp) {
      let data: Buffer;
      try {
        data = await readListedAsync(file);
      } catch {
        continue;
      }
      known = { stamp: file.stamp, sha: sha(data) };
      digests.set(file.abs, known);
    }
    entries.push([file.path, known.sha, file.exec]);
  }
  // The set without plugins is a part of the set with them: it keeps their files' digests.
  if (enabled) for (const abs of digests.keys()) if (!kept.has(abs)) digests.delete(abs);
  return { version: fingerprintOf(entries), files: entries.length, left };
}

/**
 * The home's set now, read whole from this user's home folder, as the reader
 * would pick it with no project's skills beside it: what the home sends,
 * with plugins only to a computer that keeps them (`personal-plugins`).
 */
export function personalSetFiles(
  home: string,
  enabled: EnabledClaudePlugins | undefined,
  extra: readonly PersonalFile[] = [],
): {
  files: PersonalFile[];
  left: string[];
} {
  const fit = extraWithinBudget(extra);
  const { instructions, listed, left: skills } = listSet(home, enabled, fit.bytes);
  const left = [...fit.left, ...skills];
  const files: PersonalFile[] = [...fit.files, ...(instructions ? [instructions] : [])];
  for (const file of listed) {
    try {
      files.push({ path: file.path, data: readListed(file), exec: file.exec });
    } catch {}
  }
  return { files, left };
}

/** The fingerprint of a set as it is written under a folder: what a computer kept. */
export function personalFingerprintOf(root: string): string {
  const listed: Listed[] = [];
  list(root, root, listed, Number.POSITIVE_INFINITY);
  return personalFingerprint(
    listed.map((file) => ({ path: file.path, data: readFileSync(file.abs), exec: file.exec })),
  );
}
