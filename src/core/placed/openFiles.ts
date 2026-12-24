import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";

const exec = promisify(execFile);

/**
 * What programs hold open, as the system lists it: lsof on a Mac, /proc on
 * Linux. The reading of the programs holding a closed task's folders
 * (`folderHolders`) and of who asked over a loopback connection
 * (`loopbackCaller`) both read here.
 */

/** What the open-files listing says of the programs this account may read. */
export type ProgramFiles = {
  /** Each program's own file, by number: the system's listed name may be cut or rewritten. */
  programs: ReadonlyMap<number, string>;
  /** The names each of `pids` holds open, sockets by the path they are bound to. */
  filesOf: (pids: ReadonlySet<number>) => Promise<ReadonlyMap<number, readonly string[]>>;
};

/**
 * What lsof lists for `select`, in numbers rather than names, or null when
 * it could not list. lsof exits 1 when some listing failed, with what it
 * could read on stdout, which is kept; a reading stopped at its time limit
 * is cut short, so it is null.
 */
export async function readLsof(
  select: readonly string[],
  options: { timeoutMs: number; maxBuffer?: number; requireComplete?: boolean },
): Promise<string | null> {
  try {
    // `-b` keeps lsof off the kernel calls that can block on a stuck mount,
    // which once held a whole reading past its time limit.
    const { stdout } = await exec("/usr/sbin/lsof", ["-b", "-n", "-P", "-w", ...select], {
      env: hostEnv({ LC_ALL: "C" }),
      encoding: "utf8",
      timeout: options.timeoutMs,
      ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
    });
    return stdout;
  } catch (caught) {
    const failed = caught as { stdout?: unknown; code?: unknown; killed?: boolean };
    return !options.requireComplete &&
      failed.code === 1 &&
      failed.killed !== true &&
      typeof failed.stdout === "string" &&
      failed.stdout.length > 0
      ? failed.stdout
      : null;
  }
}

/**
 * Each program's own file and open names from an lsof listing with `-F pfn`
 * among its fields. A program's first `txt` file is the program itself; the
 * libraries it loaded follow. `ps` lists the name a program gave itself
 * instead, which it may rewrite, as ssh does.
 */
export function filesFromLsof(text: string): ProgramFiles {
  const programs = new Map<number, string>();
  let pid = 0;
  let descriptor = "";
  for (const line of text.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "f") descriptor = line.slice(1);
    else if (line[0] === "n" && descriptor === "txt" && !programs.has(pid))
      programs.set(pid, line.slice(1));
  }
  return {
    programs,
    filesOf: async (wanted) => {
      const files = new Map<number, string[]>();
      let open: string[] | undefined;
      for (const line of text.split("\n")) {
        if (line[0] === "p") {
          const at = Number(line.slice(1));
          open = wanted.has(at) ? [] : undefined;
          if (open) files.set(at, open);
        } else if (line[0] === "n") open?.push(line.slice(1));
      }
      return files;
    },
  };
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

/** Each bound Unix socket's path, by the name `/proc/<pid>/fd` gives the socket (`socket:[inode]`). */
export async function procSockets(): Promise<Map<string, string>> {
  const table = await readFile("/proc/net/unix", "utf8").catch(() => "");
  const sockets = new Map<string, string>();
  for (const line of table.split("\n").slice(1)) {
    // Num RefCount Protocol Flags Type St Inode Path; a path may hold spaces.
    const row = /^\S+(?:\s+\S+){5}\s+(\d+)\s+(\/.*)$/.exec(line);
    if (row?.[1] && row[2]) sockets.set(`socket:[${row[1]}]`, row[2]);
  }
  return sockets;
}
