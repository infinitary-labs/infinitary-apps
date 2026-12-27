import { readdir, readlink } from "node:fs/promises";
import { hostEnv } from "../hostEnv";
import { programEnd, programFailure } from "../programThread";
import { execFailure } from "./execFailure";

/**
 * What programs hold open, as the system lists it: lsof on a Mac, /proc on
 * Linux. The reading of the programs holding a closed task's folders
 * (`folderHolders`) and of who asked over a loopback connection
 * (`loopbackCaller`) both read here.
 */

/**
 * What lsof lists for `select`, in numbers rather than names, or null when
 * it could not list. lsof exits 1 when some listing failed, with what it
 * could read on stdout, which is kept; a reading stopped at its time limit
 * is cut short, so it is null. `failed` hears why a null came back.
 */
export async function readLsof(
  select: readonly string[],
  options: {
    timeoutMs: number;
    maxBuffer?: number;
    requireComplete?: boolean;
    failed?: (why: string) => void;
  },
): Promise<string | null> {
  const began = performance.now();
  // `-b` keeps lsof off the kernel calls that can block on a stuck mount,
  // which once held a whole reading past its time limit.
  const end = await programEnd(
    {
      file: "/usr/sbin/lsof",
      args: ["-b", "-n", "-P", "-w", ...select],
      env: hostEnv({ LC_ALL: "C" }),
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
    },
    options.timeoutMs,
  );
  if (end && !end.over) {
    if (end.code === 0) return end.stdout;
    if (!options.requireComplete && end.code === 1 && end.stdout) return end.stdout;
  }
  const why = programFailure("lsof", end);
  options.failed?.(execFailure(why, options.timeoutMs, performance.now() - began));
  return null;
}

export async function procPids(): Promise<number[] | null> {
  try {
    return (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry)).map(Number);
  } catch {
    return null;
  }
}

export async function procOpenFiles(pid: number): Promise<string[]> {
  const fds = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
  const targets = await Promise.all(
    fds.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")),
  );
  return targets.filter((target) => target !== "");
}
