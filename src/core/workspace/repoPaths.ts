import { lstatSync, realpathSync, symlinkSync } from "node:fs";
import { resolve } from "node:path";
import { folderLinkType } from "../platform";

/** A folder itself, never a link to one: a fleet-root index link is not a project's folder. */
export function isRealFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** A fleet-root link to a project folder: a junction on Windows (`folderLinkType`). */
export function linkFolder(target: string, path: string): void {
  symlinkSync(target, path, folderLinkType());
}
