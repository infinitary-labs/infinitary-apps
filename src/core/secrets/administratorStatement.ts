import { constants } from "node:fs";
import { access, lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonical, sha256 } from "./custody";

/**
 * An administrator's statement (docs/secrets.md, "Confirming a phone in the
 * terminal"): one line in a file only this computer's administrator can
 * write, naming by digest the one phone key and offer it confirms. A program
 * running as the home's own user can write the same line, but never as root
 * in root's own folder, and the home counts nothing else.
 */

const FORMAT = "infinitary-approver/1";
const MOST_BYTES = 256;

/** Everything one confirmation covers; a change to any of it needs a new one. */
export type StatedOffer = {
  /** The home's own id (`Authority.home`), so no other home takes it. */
  home: string;
  /** The user the home runs as. */
  uid: number;
  paired: string;
  device: string;
  label: string;
  /** SPKI DER, base64. */
  key: string;
  /** Drawn by the home for this offer alone, once the key was in. */
  nonce: string;
};

export function administratorStatement(offer: StatedOffer): string {
  return `${FORMAT} ${sha256(canonical(offer))}`;
}

export const STATEMENT = /^infinitary-approver\/1 [0-9a-f]{64}$/;

/** Root's own folder that a restart of the computer empties, by its real path. */
export function statementDir(platform: string): string | undefined {
  if (platform === "linux") return "/run/infinitary";
  if (platform === "darwin") return "/private/var/run/infinitary";
  return undefined;
}

export function statementFile(dir: string, uid: number): string {
  return join(dir, `approve-${uid}`);
}

/**
 * What the administrator's shell runs, as root: it takes the statement as its
 * one argument and runs no program of Infinitary's. No single quote, so the
 * whole of it fits in one pair of them.
 */
export function statementScript(dir: string, uid: number): string {
  // i18n-exempt: a script the shell runs
  return [
    "PATH=/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin",
    "export PATH",
    "umask 022",
    `d=${dir}`,
    'mkdir -p "$d" && chown 0:0 "$d" && chmod 755 "$d" || exit 1',
    't=$(mktemp "$d/.approve.XXXXXX") || exit 1',
    `printf "%s\\n" "$1" > "$t" && chmod 644 "$t" && mv -f "$t" "${statementFile("$d", uid)}"`,
  ].join("; ");
}

async function writableHere(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The statement in `file`, or nothing unless only root could have put it
 * there: every folder down to it is root's own, none is a link, this user can
 * write none of them, and the file is root's own plain file with one name.
 * The file is judged by the opened handle, never by its path again.
 */
export async function readAdministratorStatement(file: string): Promise<string | undefined> {
  try {
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      const facts = await lstat(folder);
      if (!facts.isDirectory() || facts.uid !== 0 || (await writableHere(folder))) return undefined;
      if (folder === dirname(folder)) break;
    }
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const facts = await handle.stat();
      if (
        !facts.isFile() ||
        facts.uid !== 0 ||
        facts.nlink !== 1 ||
        (facts.mode & 0o022) !== 0 ||
        facts.size > MOST_BYTES
      )
        return undefined;
      return (await handle.readFile("utf8")).trimEnd();
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}
