import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What the container this process runs in limits, read from its cgroup.
 * Inside a Kubernetes pod or another container, `/proc/meminfo` and the
 * processor count describe the whole node, so every Linux capacity reading
 * takes the smaller of the node and these limits (docs/heavy-runs.md,
 * "A container's limits").
 */
export type CgroupLimits = {
  /** Processors the container may keep busy, fractional (`cpu.max` quota over period): the least of every level; absent with no limit. */
  cpuLimit?: number;
  /** Each level that sets a quota, with that level's own cumulative processor time in microseconds. */
  cpuLevels?: { limit: number; usageUsec?: number }[];
  /** Memory cap in bytes: the least of every level; absent with no limit. */
  memoryLimitBytes?: number;
  /**
   * The least, over every level that sets a cap, of its cap less that level's
   * own working set (usage less inactive file cache). A parent's cap is
   * shared with its other groups, so a level's room comes from its own usage.
   */
  memoryRoomBytes?: number;
};

/** Reads one file as text, or nothing for a file that is absent or unreadable. */
export type CgroupRead = (path: string) => string | undefined;

/** Cgroup v1 reports an unlimited memory cap as a value near 2^63; anything past this is no cap. */
const UNLIMITED_BYTES = 2 ** 60;

const readOrNothing: CgroupRead = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

function positiveInteger(text: string | undefined): number | undefined {
  const value = text?.trim();
  if (!value || !/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** Cgroup v2 `cpu.max`: `<quota|max> <period>` in microseconds. */
export function cpuLimitFromCpuMax(text: string | undefined): number | undefined {
  const match = /^(max|\d+)\s+(\d+)$/.exec(text?.trim() ?? "");
  if (!match || match[1] === "max") return undefined;
  const quota = Number(match[1]);
  const period = Number(match[2]);
  return quota > 0 && period > 0 ? quota / period : undefined;
}

/** Cgroup v1 `cpu.cfs_quota_us` (-1 for none) over `cpu.cfs_period_us`. */
export function cpuLimitFromCfs(
  quotaText: string | undefined,
  periodText: string | undefined,
): number | undefined {
  const quota = positiveInteger(quotaText);
  const period = positiveInteger(periodText);
  return quota && period ? quota / period : undefined;
}

/** Cgroup v2 `memory.max` (`max` for none) or v1 `memory.limit_in_bytes` (a huge number for none). */
export function memoryLimitFromText(text: string | undefined): number | undefined {
  const bytes = positiveInteger(text);
  return bytes !== undefined && bytes < UNLIMITED_BYTES ? bytes : undefined;
}

/** A named counter from a flat `memory.stat` or `cpu.stat`. */
export function statValue(text: string | undefined, name: string): number | undefined {
  const match = new RegExp(`^${name}\\s+(\\d+)$`, "m").exec(text ?? "");
  const value = match?.[1] ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(value) ? value : undefined;
}

/**
 * Usage the way the kubelet counts it: current usage less inactive file
 * cache, which the kernel gives back before it kills anything.
 */
export function workingSetBytes(
  currentText: string | undefined,
  statText: string | undefined,
  inactiveFileName: string,
): number | undefined {
  const current = positiveInteger(currentText) ?? (currentText?.trim() === "0" ? 0 : undefined);
  if (current === undefined) return undefined;
  return Math.max(0, current - (statValue(statText, inactiveFileName) ?? 0));
}

/** The directory and each ancestor up to (not past) the mount, nearest first. */
function chain(mount: string, path: string): string[] {
  const parts = path.split("/").filter((part) => part.length > 0 && part !== "..");
  const dirs: string[] = [];
  for (let depth = parts.length; depth >= 0; depth--)
    dirs.push(join(mount, ...parts.slice(0, depth)));
  return dirs;
}

function smaller(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

type Level = {
  cpu?: number;
  cpuUsageUsec?: number;
  memory?: number;
  working?: number;
};

/**
 * A limit applies when it is set on the process's own group or any group
 * above it. Each such level is judged by its own usage, since the groups
 * under a shared parent fill the parent's cap together.
 */
function fromLevels(levels: Level[]): CgroupLimits | undefined {
  const limits: CgroupLimits = {};
  for (const level of levels) {
    if (level.cpu !== undefined) {
      limits.cpuLimit = smaller(limits.cpuLimit, level.cpu);
      limits.cpuLevels = [
        ...(limits.cpuLevels ?? []),
        {
          limit: level.cpu,
          ...(level.cpuUsageUsec === undefined ? {} : { usageUsec: level.cpuUsageUsec }),
        },
      ];
    }
    if (level.memory !== undefined) {
      limits.memoryLimitBytes = smaller(limits.memoryLimitBytes, level.memory);
      limits.memoryRoomBytes = smaller(
        limits.memoryRoomBytes,
        Math.max(0, level.memory - (level.working ?? 0)),
      );
    }
  }
  return limits.cpuLimit === undefined && limits.memoryLimitBytes === undefined
    ? undefined
    : limits;
}

function readV2(root: string, path: string, read: CgroupRead): CgroupLimits | undefined {
  const mount = join(root, "sys/fs/cgroup");
  if (read(join(mount, "cgroup.controllers")) === undefined) return undefined;
  return fromLevels(
    chain(mount, path).map((dir) => ({
      cpu: cpuLimitFromCpuMax(read(join(dir, "cpu.max"))),
      cpuUsageUsec: statValue(read(join(dir, "cpu.stat")), "usage_usec"),
      memory: memoryLimitFromText(read(join(dir, "memory.max"))),
      working: workingSetBytes(
        read(join(dir, "memory.current")),
        read(join(dir, "memory.stat")),
        "inactive_file",
      ),
    })),
  );
}

function readV1(
  root: string,
  paths: Map<string, string>,
  read: CgroupRead,
): CgroupLimits | undefined {
  const base = join(root, "sys/fs/cgroup");
  const cpuPath = paths.get("cpu") ?? paths.get("cpuacct") ?? "/";
  const cpuMount = ["cpu,cpuacct", "cpu", "cpuacct"]
    .map((name) => join(base, name))
    .find((dir) => read(join(dir, "cpu.cfs_period_us")) !== undefined);
  const cpuLevels: Level[] = cpuMount
    ? chain(cpuMount, cpuPath).map((dir) => {
        const nanos = positiveInteger(read(join(dir, "cpuacct.usage")));
        return {
          cpu: cpuLimitFromCfs(
            read(join(dir, "cpu.cfs_quota_us")),
            read(join(dir, "cpu.cfs_period_us")),
          ),
          cpuUsageUsec: nanos === undefined ? undefined : Math.floor(nanos / 1000),
        };
      })
    : [];
  const memoryLevels: Level[] = chain(join(base, "memory"), paths.get("memory") ?? "/").map(
    (dir) => ({
      memory: memoryLimitFromText(read(join(dir, "memory.limit_in_bytes"))),
      working: workingSetBytes(
        read(join(dir, "memory.usage_in_bytes")),
        read(join(dir, "memory.stat")),
        "total_inactive_file",
      ),
    }),
  );
  return fromLevels([...cpuLevels, ...memoryLevels]);
}

/** Each controller's group path from `/proc/self/cgroup`, with v2's as `""`. */
export function parseProcCgroup(text: string): { v2?: string; v1: Map<string, string> } {
  const v1 = new Map<string, string>();
  let v2: string | undefined;
  for (const line of text.split("\n")) {
    const match = /^(\d+):([^:]*):(.*)$/.exec(line.trim());
    if (!match) continue;
    const [, id, controllers, path] = match;
    if (id === "0" && controllers === "") v2 = path ?? "/";
    else for (const name of (controllers ?? "").split(",")) if (name) v1.set(name, path ?? "/");
  }
  return { ...(v2 === undefined ? {} : { v2 }), v1 };
}

/**
 * The limits of this process's cgroup, or nothing where it has none (a Mac,
 * Windows, or Linux outside a container). `root` and `read` let a test
 * stand a captured container's files in place of this computer's.
 */
export function readCgroupLimits(
  options: { root?: string; read?: CgroupRead } = {},
): CgroupLimits | undefined {
  const root = options.root ?? "/";
  const read = options.read ?? readOrNothing;
  const own = read(join(root, "proc/self/cgroup"));
  if (own === undefined) return undefined;
  const parsed = parseProcCgroup(own);
  return (
    (parsed.v2 === undefined ? undefined : readV2(root, parsed.v2, read)) ??
    (parsed.v1.size > 0 ? readV1(root, parsed.v1, read) : undefined)
  );
}

/**
 * Processors this process may use: the smaller of what the operating system
 * counts and the cgroup's quota, never below one.
 */
export function limitedProcessors(counted: number, limits: CgroupLimits | undefined): number {
  if (limits?.cpuLimit === undefined) return counted;
  return Math.max(1, Math.min(counted, Math.floor(limits.cpuLimit)));
}
