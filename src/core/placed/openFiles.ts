import { type ChildProcessByStdio, spawn } from "node:child_process";
import { readdir, readlink } from "node:fs/promises";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { hostEnv } from "../hostEnv";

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
 * or past `maxBuffer` is cut short, so it is null.
 *
 * `keep`, for a listing in `-F0` fields, where a newline ends each process's
 * and each file's set of fields, passes on only the sets it accepts, as they
 * arrive: `maxBuffer` then bounds what the caller reads, never the sets it
 * discards.
 */
export async function readLsof(
  select: readonly string[],
  options: {
    timeoutMs: number;
    maxBuffer: number;
    requireComplete?: boolean;
    keep?: (set: string) => boolean;
  },
): Promise<string | null> {
  const { timeoutMs, maxBuffer, requireComplete, keep } = options;
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<null, Readable, null>;
    try {
      // `-b` keeps lsof off the kernel calls that can block on a stuck mount,
      // which once held a whole reading past its time limit.
      child = spawn("/usr/sbin/lsof", ["-b", "-n", "-P", "-w", ...select], {
        env: hostEnv({ LC_ALL: "C" }),
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => stop(), timeoutMs);
    const decoder = new StringDecoder("utf8");
    // Copies, never slices of the listing: V8 keeps a whole string alive for
    // one slice of it, which would hold the sets `keep` discards past `maxBuffer`.
    const kept: Buffer[] = [];
    let keptBytes = 0;
    let unfinished = "";
    let settled = false;
    const settle = (text: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      kept.length = 0;
      unfinished = "";
      resolve(text);
    };
    // A cut reading answers at once: lsof can take its time to end after the
    // signal, and nothing it writes after counts.
    const stop = () => {
      settle(null);
      child.kill();
      child.stdout?.destroy();
    };
    const add = (text: string) => {
      const bytes = Buffer.from(text, "utf8");
      keptBytes += bytes.length;
      if (keptBytes > maxBuffer) stop();
      else kept.push(bytes);
    };
    const take = (text: string, last: boolean) => {
      if (!keep) {
        add(text);
        return;
      }
      unfinished += text;
      let start = 0;
      let end = unfinished.indexOf("\n");
      while (end !== -1 && !settled) {
        const set = unfinished.slice(start, end + 1);
        if (keep(set)) add(set);
        start = end + 1;
        end = unfinished.indexOf("\n", start);
      }
      if (settled) return;
      unfinished = unfinished.slice(start);
      if (last) {
        if (unfinished && keep(unfinished)) add(unfinished);
      } else if (unfinished.length > maxBuffer) {
        // The set still arriving is held whole, so it is bounded too.
        stop();
      }
    };
    // Listened for before stdout is touched: a spawn out of descriptors
    // queues this error and opens no stdout at all.
    child.on("error", () => settle(null));
    if (!child.stdout) return;
    child.stdout.on("error", stop);
    child.stdout.on("data", (chunk: Buffer) => {
      if (!settled) take(decoder.write(chunk), false);
    });
    child.on("close", (code) => {
      if (settled) return;
      take(decoder.end(), true);
      if (settled) return;
      const text = Buffer.concat(kept).toString("utf8");
      settle(code === 0 || (code === 1 && !requireComplete && text.length > 0) ? text : null);
    });
  });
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
