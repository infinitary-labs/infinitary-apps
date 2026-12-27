import { dirname, join } from "node:path";
import { lstat, readdir, readFile, realpath } from "./plainFs";
import { hostPlatform } from "./platform";

const MOUNT_LIST = "/proc/self/mountinfo";

export type FolderMounts = "none" | "mounted" | "unknown";

export async function folderMounts(folder: string): Promise<FolderMounts> {
  return hostPlatform() === "linux" ? listedMounts(folder) : deviceMounts(folder);
}

async function listedMounts(folder: string): Promise<FolderMounts> {
  const real = await realpath(folder).catch(() => undefined);
  if (real === undefined) return "unknown";
  const list = await readFile(MOUNT_LIST, "utf8").catch(() => undefined);
  if (!list) return "unknown";

  const lines = list.replace(/\n$/, "").split("\n");
  const prefix = real.endsWith("/") ? real : `${real}/`;
  let mounted = false;
  for (const line of lines) {
    const separator = line.indexOf(" - ");
    if (separator === -1 || separator + " - ".length === line.length) return "unknown";
    const [, , , , point, options] = line.slice(0, separator).split(" ", 6);
    if (!point?.startsWith("/") || !options) return "unknown";
    const path = point.replace(/\\(040|011|012|134)/g, (_escape, octal: string) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
    if (path === real || path.startsWith(prefix)) mounted = true;
  }
  return mounted ? "mounted" : "none";
}

async function deviceMounts(folder: string): Promise<FolderMounts> {
  const [stat, parent] = await Promise.all(
    [folder, dirname(folder)].map((path) => lstat(path).catch(() => undefined)),
  );
  if (!stat || !parent?.isDirectory() || stat.dev !== parent.dev) return "mounted";
  return (await crossesDevice(folder, stat.dev)) ? "mounted" : "none";
}

async function crossesDevice(path: string, device: number): Promise<boolean> {
  const entries = await readdir(path).catch(() => undefined);
  if (!entries) return true;
  for (const entry of entries) {
    const child = join(path, entry);
    const stat = await lstat(child).catch(() => undefined);
    if (!stat) return true;
    if (stat.isSymbolicLink()) continue;
    if (stat.dev !== device) return true;
    if (stat.isDirectory() && (await crossesDevice(child, device))) return true;
  }
  return false;
}
