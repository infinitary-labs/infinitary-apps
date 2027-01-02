import { createHash } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  readdir,
  readlink,
  rmdir,
  stat,
  symlink,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hostPlatform } from "../platform";
import type { TaskShell } from "../session/session";
import { LINUX_TEMP_MAX_BYTES } from "../storage/temporaryFolder";

/** With no home, no short name is made: each folder is given as it is. */
type Place = { platform: NodeJS.Platform; home?: string };

/** A test run sets `INFINITARY_TASK_TEMP_LINKS=none`, so it leaves no link in a person's home. */
const here = (): Place => ({
  platform: hostPlatform(),
  ...(process.env.INFINITARY_TASK_TEMP_LINKS === "none" ? {} : { home: homedir() }),
});

const LINK_NAME = /^[0-9a-f]{12}$/;

/**
 * A task's temporary folder as its programs are given it (docs/task-retention.md,
 * "What its programs take as their temporary folder"): every command of a task
 * gets this, so two tasks that write one file name to `$TMPDIR` never meet. The
 * folder is made as the task's session opens (`provisionTaskTemp`), and its short name here.
 */
export async function taskTempEnv(temp: string, place = here()): Promise<Record<string, string>> {
  const path = await namedShort(temp, place);
  return {
    // Git Bash reads a backslash in `$TMPDIR/x` left unquoted as an escape.
    TMPDIR: place.platform === "win32" ? path.replaceAll("\\", "/") : path,
    TMP: path,
    TEMP: path,
  };
}

/** The same for a program started beside a shell; nothing where the folder is gone or was never made. */
export async function openTaskTempEnv(temp: string): Promise<Record<string, string>> {
  return access(temp).then(
    () => taskTempEnv(temp),
    () => ({}),
  );
}

/**
 * A crewmate's shell with its task's temporary folder laid in. A container's
 * commands take none of these: no path crosses into one (`enterScript.ts`).
 */
export async function withTaskTemp(
  shell: TaskShell | undefined,
  temp: string | undefined,
): Promise<TaskShell | undefined> {
  if (temp === undefined || shell?.enter) return shell;
  return {
    ...shell,
    env: { ...shell?.env, ...(await taskTempEnv(temp)) },
    path: shell?.path ?? [],
  };
}

/** Where the short names are kept: out of the system's own temporary folder and Caches, which it empties while a task rests. */
function linksDir({ platform, home }: Place): string | undefined {
  if (home === undefined) return undefined;
  // i18n-exempt: folder names on disk, never shown as words
  if (platform === "darwin") return join(home, "Library", "Infinitary", "temp");
  // i18n-exempt: a folder name on disk, never shown as words
  if (platform === "linux") return join(home, ".infinitary", "temp");
  return undefined;
}

/**
 * `temp` itself, or a link to it where its own path would break programs: a Mac
 * keeps it under "Application Support", whose space splits an unquoted
 * `$TMPDIR`, and a local socket's whole path holds 104 bytes there and 108 on
 * Linux, where Chromium ends past `LINUX_TEMP_MAX_BYTES`. The link's name is the
 * folder's own mark. One that cannot be made, or leads elsewhere, leaves `temp`.
 */
async function namedShort(temp: string, place: Place): Promise<string> {
  const dir = linksDir(place);
  const plain = pathToFileURL(temp).pathname === temp;
  if (!dir || (plain && Buffer.byteLength(temp) <= LINUX_TEMP_MAX_BYTES)) return temp;
  const target = resolve(temp);
  const link = join(dir, createHash("sha256").update(target).digest("hex").slice(0, 12));
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // One already there is read below: this folder's own, or another's.
    await symlink(target, link).catch(() => undefined);
    return (await readlink(link)) === target ? link : temp;
  } catch (error) {
    console.warn(
      `[tasks] no short name for ${temp}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return temp;
  }
}

/** Removes each short name whose folder is gone, as a closed task's is. */
export async function dropTempLinks(place = here()): Promise<void> {
  const dir = linksDir(place);
  if (!dir) return;
  try {
    for (const name of await readdir(dir)) {
      const link = join(dir, name);
      if (!LINK_NAME.test(name) || !(await lstat(link)).isSymbolicLink()) continue;
      const gone = await stat(link).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === "ENOENT",
      );
      if (gone) await unlink(link);
    }
  } catch {
    // No link was ever made, or two closes at once reached for one; the next close looks again.
  }
}

/** After everything of the app went from this computer: its links, and their folders once nothing else is in them. */
export async function removeTempLinks(place = here()): Promise<void> {
  await dropTempLinks(place);
  const dir = linksDir(place);
  for (const folder of dir ? [dir, dirname(dir)] : []) await rmdir(folder).catch(() => undefined);
}
