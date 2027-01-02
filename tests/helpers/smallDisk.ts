import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import threads from "node:worker_threads";

// One disk for every thread. A thread has a `node:fs` of its own, so once this file is loaded, each
// thread started from a program's text runs `replaceFiles` first, on memory all of them share.
// A thread that already runs stays on the real disk: a test file that shares its worker with others
// belongs on the isolated list (`isolatedUnit`, vitest.config.ts).
const SHARED = "small-disk";
const FOLDER_AT = 16;
const known = threads.getEnvironmentData(SHARED) as SharedArrayBuffer | undefined;
const memory = known ?? new SharedArrayBuffer(FOLDER_AT + 4_096);
/** The bytes left, and 1 while nothing is given back. */
const space = new Float64Array(memory, 0, 2);
/** The folder the disk is under, ended by a zero; empty while there is no small disk. */
const under = Buffer.from(memory, FOLDER_AT);

if (!known) {
  threads.setEnvironmentData(SHARED, memory);
  const first = `require(${JSON.stringify(fileURLToPath(import.meta.url))}).replaceFiles();`;
  const Started = threads.Worker;
  Object.assign(threads, {
    Worker: class extends Started {
      constructor(program: string | URL, options: threads.WorkerOptions = {}) {
        super(options.eval ? `${first}${program}` : program, options);
      }
    },
  });
  syncBuiltinESMExports();
}

/** Puts the disk under this thread's `node:fs`, and returns what takes it away again. */
export function replaceFiles(): () => void {
  const { openSync, closeSync, writeFileSync, appendFileSync, truncateSync, rmSync } = fs;
  const real = { openSync, closeSync, writeFileSync, appendFileSync, truncateSync, rmSync };
  const opened = new Map<number, string>();
  const ours = (path: unknown): path is string =>
    typeof path === "string" &&
    under[0] !== 0 &&
    path.startsWith(under.toString("utf8", 0, under.indexOf(0))) &&
    path.endsWith(".jsonl");
  const refusal = (syscall: string) =>
    Object.assign(new Error(`ENOSPC: no space left on device, ${syscall}`), {
      errno: -28,
      code: "ENOSPC",
      syscall,
    });
  const take = (data: unknown, write: (bytes: Buffer) => void) => {
    const bytes = Buffer.from(data as string);
    const fits = bytes.subarray(0, Math.min(bytes.length, space[0] as number));
    write(fits);
    space[0] = (space[0] as number) - fits.length;
    if (fits.length < bytes.length) throw refusal("write");
  };
  // Not through Node's own `appendFileSync`, which calls the replaced `writeFileSync` and would take the room twice.
  const written = (to: fs.PathOrFileDescriptor, flag: string, bytes: Buffer) => {
    const fd = typeof to === "number" ? to : real.openSync(to as string, flag);
    try {
      if (bytes.length > 0) fs.writeSync(fd, bytes);
    } finally {
      if (fd !== to) real.closeSync(fd);
    }
  };
  const giveBack = (path: string, syscall: string, change: () => void) => {
    if (space[1] === 1) throw refusal(syscall);
    const before = fs.statSync(path).size;
    change();
    space[0] = (space[0] as number) + before - (fs.existsSync(path) ? fs.statSync(path).size : 0);
  };
  Object.assign(fs, {
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = real.openSync(...args);
      if (ours(args[0])) opened.set(fd, args[0]);
      return fd;
    },
    closeSync: (fd: number) => {
      opened.delete(fd);
      real.closeSync(fd);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const [to, data] = args;
      if (typeof to === "number" ? !opened.has(to) : !ours(to)) return real.writeFileSync(...args);
      take(data, (bytes) => written(to, "w", bytes));
    },
    appendFileSync: (...args: Parameters<typeof fs.appendFileSync>) => {
      const [to, data] = args;
      if (!ours(to)) return real.appendFileSync(...args);
      take(data, (bytes) => written(to, "a", bytes));
    },
    truncateSync: (path: string, size?: number) => {
      if (!ours(path)) return real.truncateSync(path, size);
      giveBack(path, "ftruncate", () => real.truncateSync(path, size));
    },
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      const [path] = args;
      if (!ours(path)) return real.rmSync(...args);
      giveBack(path, "unlink", () => real.rmSync(...args));
    },
  });
  syncBuiltinESMExports();
  return () => {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  };
}

/**
 * A disk with little room, under one folder's `.jsonl` files only: a write takes the bytes that
 * still fit and is then refused with the system's own answer, as a real full volume does, and
 * what is cut off or removed gives its room back. Every byte lands in a real file. `keepsHalf`
 * also refuses to give anything back until there is room, as a volume that copies on write can.
 */
export function smallDisk(folder: string) {
  const free = () => {
    space.set([Number.POSITIVE_INFINITY, 0]);
  };
  free();
  under.fill(0);
  under.write(folder);
  const putBack = replaceFiles();
  return {
    /** Leaves `bytes` free. */
    fill(bytes: number, options: { keepsHalf?: boolean } = {}) {
      space.set([bytes, options.keepsHalf === true ? 1 : 0]);
    },
    free,
    restore() {
      under.fill(0);
      putBack();
    },
  };
}
