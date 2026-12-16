import { spawn } from "node:child_process";
import { readdir, readlink } from "node:fs/promises";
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
    // `-b` keeps lsof off the kernel calls that can block on a stuck mount,
    // which once held a whole reading past its time limit.
    const child = spawn("/usr/sbin/lsof", ["-b", "-n", "-P", "-w", ...select], {
      env: hostEnv({ LC_ALL: "C" }),
      stdio: ["ignore", "pipe", "ignore"],
    });
    const decoder = new StringDecoder("utf8");
    const kept: string[] = [];
    let keptBytes = 0;
    let unfinished = "";
    let cut = false;
    const stop = () => {
      cut = true;
      child.kill();
    };
    const add = (text: string) => {
      keptBytes += Buffer.byteLength(text);
      if (keptBytes > maxBuffer) stop();
      else kept.push(text);
    };
    const take = (text: string, last: boolean) => {
      if (!keep) {
        add(text);
        return;
      }
      unfinished += text;
      let start = 0;
      let end = unfinished.indexOf("\n");
      while (end !== -1 && !cut) {
        const set = unfinished.slice(start, end + 1);
        if (keep(set)) add(set);
        start = end + 1;
        end = unfinished.indexOf("\n", start);
      }
      unfinished = unfinished.slice(start);
      if (cut) return;
      if (last) {
        if (unfinished && keep(unfinished)) add(unfinished);
      } else if (unfinished.length > maxBuffer) {
        // The set still arriving is held whole, so it is bounded too.
        stop();
      }
    };
    const timer = setTimeout(stop, timeoutMs);
    let settled = false;
    const settle = (text: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(text);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      if (!cut) take(decoder.write(chunk), false);
    });
    child.on("error", () => settle(null));
    child.on("close", (code) => {
      if (!cut) take(decoder.end(), true);
      const text = kept.join("");
      settle(
        !cut && (code === 0 || (code === 1 && !requireComplete && text.length > 0)) ? text : null,
      );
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
