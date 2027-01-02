import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
} from "../plainFs";
import { folderLinkType, hostPlatform } from "../platform";

const ALIAS_NAME = /^inf-[0-9a-f]{12}$/;

function aliasRoot(): string {
  return hostPlatform() !== "win32" && existsSync("/tmp") ? "/tmp" : tmpdir();
}

export function taskTempLinkPath(dir: string): string {
  const id = createHash("sha256").update(resolve(dir)).digest("hex").slice(0, 12);
  return join(aliasRoot(), `inf-${id}`);
}

function targetOf(link: string): string {
  return resolve(dirname(link), readlinkSync(link));
}

export function removeStaleTaskTempLinks(): void {
  const root = aliasRoot();
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!ALIAS_NAME.test(name)) continue;
    const link = join(root, name);
    try {
      if (!lstatSync(link).isSymbolicLink()) continue;
      if (existsSync(targetOf(link))) continue;
      unlinkSync(link);
    } catch {}
  }
}

export function taskTempLink(dir: string): string {
  const target = resolve(dir);
  const link = taskTempLinkPath(target);
  if (link === target) return target;
  removeStaleTaskTempLinks();
  try {
    const existing = lstatSync(link);
    if (existing.isSymbolicLink() && targetOf(link) === target) return link;
    if (existing.isSymbolicLink()) {
      if (existsSync(targetOf(link))) return dir;
      unlinkSync(link);
    } else {
      return dir;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return dir;
  }
  try {
    symlinkSync(target, link, folderLinkType());
    return link;
  } catch {
    return dir;
  }
}

export function removeTaskTempLink(dir: string): void {
  const target = resolve(dir);
  const link = taskTempLinkPath(target);
  try {
    if (!lstatSync(link).isSymbolicLink()) return;
    if (targetOf(link) !== target) return;
    unlinkSync(link);
  } catch {
    return;
  }
}
