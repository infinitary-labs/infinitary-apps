import { existsSync, lstatSync, opendirSync } from "node:fs";
import { DATABASE_SIDECARS } from "../files/heldTogether";

export type FileFacts = {
  kind: "file" | "folder" | "other";
  size: number;
  mtimeMs: number;
  ctimeMs: number;
};

/** What stands at a path itself, a link never followed; null for nothing. */
export function factsOf(abs: string): FileFacts | null {
  try {
    // A name gone is no error here: a deleted tree names hundreds of thousands, and each error costs a stack.
    const facts = lstatSync(abs, { throwIfNoEntry: false });
    if (!facts) return null;
    const kind = facts.isFile() ? "file" : facts.isDirectory() ? "folder" : "other";
    return { kind, size: facts.size, mtimeMs: facts.mtimeMs, ctimeMs: facts.ctimeMs };
  } catch {
    return null;
  }
}

export function isEmptyFolder(abs: string): boolean {
  try {
    const folder = opendirSync(abs);
    try {
      return folder.readSync() === null;
    } finally {
      folder.closeSync();
    }
  } catch {
    return false;
  }
}

/**
 * Whether a file is a database by its name or the files SQLite keeps beside
 * it, without opening it: a plain read of a database file in a process that
 * holds it would drop SQLite's locks there.
 */
export function looksLikeDatabase(abs: string): boolean {
  if (/\.(db|sqlite|sqlite3)$/.test(abs)) return true;
  return DATABASE_SIDECARS.some((suffix) => existsSync(`${abs}${suffix}`));
}
