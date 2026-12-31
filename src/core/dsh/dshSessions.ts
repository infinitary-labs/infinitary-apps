import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type { DshSessionView } from "@shared/dshSessions";
import koffi from "koffi";
import { hostPlatform } from "../platform";

/**
 * The DeepSeek Harness sessions open on this computer, read from DSH's own
 * session store (`$DSH_HOME/sessions/<cwd>/<session-id>/`). DSH keeps one
 * directory per session; a DSH process owns a session while it holds
 * `session.lock` (a POSIX flock, released by the kernel when the process
 * exits), and writes the conversation to `session.v4.jsonl.zstd`, one zstd
 * frame per append.
 *
 * The orbit lists what is open right now: a locked session is one a DSH
 * process has loaded (what DSH Web's own session list calls live). Nothing
 * here is the app's record of a crewmate's turn - that is `dshRecord.ts`.
 */

/** DSH's home: `$DSH_HOME`, else `~/.dsh`. */
export function dshHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.DSH_HOME || join(homedir(), ".dsh");
}

/** The zstd frame magic, little-endian: every appended frame starts with it. */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
/** Frames read from the start of a log for the header and the first title. */
const HEAD_FRAMES = 32;
/** Frames read at the end of a log for the latest title and the last turn. */
const TAIL_FRAMES = 4;

// flock(2) through libc, bound once: the kernel says whether a DSH process
// still owns the session. Without libc (a platform koffi cannot load it on)
// no session reads as open.
const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;
let flockBound: ((fd: number, op: number) => number) | null | undefined;

function flockOf(): ((fd: number, op: number) => number) | null {
  if (flockBound !== undefined) return flockBound;
  try {
    const lib = koffi.load(
      hostPlatform() === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
    );
    // i18n-exempt: a native function signature, never shown to a person.
    flockBound = lib.func("int flock(int fd, int operation)") as (fd: number, op: number) => number;
  } catch {
    flockBound = null;
  }
  return flockBound;
}

/** Whether a DSH process holds `session.lock` right now (a non-blocking flock probe). */
export async function sessionLockHeld(lockPath: string): Promise<boolean> {
  const flock = flockOf();
  if (!flock) return false;
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(lockPath, "r");
  } catch {
    return false;
  }
  try {
    if (flock(handle.fd, LOCK_EX | LOCK_NB) === 0) {
      flock(handle.fd, LOCK_UN);
      return false;
    }
    return true;
  } finally {
    await handle.close();
  }
}

type SessionSummary = {
  id: string;
  title: string | null;
  cwd: string | null;
  createdAt: number;
  updatedAt: number;
  running: boolean;
};

/** What the lines of one decompressed frame say about the session. */
type Seen = { title?: string; lastType?: string; lastTime?: number };

/** What one log read has said so far, kept across reads by file size. */
type LogState = { size: number; tail: number; summary: SessionSummary };

const logs = new Map<string, LogState>();

/** Every offset in `buf` where a zstd frame starts. */
function frameStarts(buf: Buffer): number[] {
  const starts: number[] = [];
  for (let at = buf.indexOf(ZSTD_MAGIC); at >= 0; at = buf.indexOf(ZSTD_MAGIC, at + 1))
    starts.push(at);
  return starts;
}

/** One frame's text, or null when it is not a whole frame yet. */
function frameText(buf: Buffer, start: number, end: number): string | null {
  try {
    return zstdDecompressSync(buf.subarray(start, end)).toString("utf8");
  } catch {
    return null;
  }
}

/** What the lines of one frame say: a title, and the last turn's start or end. */
function applyLines(text: string, seen: Seen): void {
  for (const line of text.split("\n")) {
    if (line.includes('"session/title"')) {
      try {
        const event = JSON.parse(line) as { type?: string; data?: { title?: string } };
        if (event.type === "session/title" && typeof event.data?.title === "string")
          seen.title = event.data.title;
      } catch {
        // a torn or foreign line: skipped
      }
      continue;
    }
    if (!line.includes('"turn/start"') && !line.includes('"turn/end"')) continue;
    try {
      const event = JSON.parse(line) as { type?: string; time?: number };
      if (event.type === "turn/start" || event.type === "turn/end") {
        seen.lastType = event.type;
        if (typeof event.time === "number") seen.lastTime = event.time;
      }
    } catch {
      // as above
    }
  }
}

type Header = { id: string; cwd: string | null; createdAt: number; subagent: boolean };

function headerOf(text: string): Header | null {
  const line = text.split("\n").find((candidate) => candidate.startsWith("{"));
  if (!line) return null;
  try {
    const header = JSON.parse(line) as {
      type?: string;
      id?: string;
      cwd?: string;
      createdAt?: number;
      origin?: string;
      parentSession?: string;
    };
    if (header.type !== "session" || typeof header.id !== "string") return null;
    return {
      id: header.id,
      cwd: header.cwd ?? null,
      createdAt: header.createdAt ?? 0,
      subagent: header.origin === "subagent" || header.parentSession !== undefined,
    };
  } catch {
    return null;
  }
}

function merged(summary: SessionSummary, seen: Seen): SessionSummary {
  return {
    ...summary,
    ...(seen.title !== undefined ? { title: seen.title } : {}),
    ...(seen.lastTime !== undefined
      ? { updatedAt: Math.max(summary.createdAt, seen.lastTime) }
      : {}),
    ...(seen.lastType !== undefined ? { running: seen.lastType === "turn/start" } : {}),
  };
}

/**
 * One session log's summary: the header (id, cwd, createdAt), the latest
 * title and the last turn event. A log is read frame by frame - its first
 * frames and its last ones - so a session with a huge history costs its
 * edges only; an append re-reads from the last frame read.
 */
export async function readSessionLog(path: string, size: number): Promise<SessionSummary | null> {
  const cached = logs.get(path);
  if (cached && cached.size === size) return cached.summary;
  const buf = await readFile(path);
  const seen: Seen = {};

  /** Reads the frames starting at `base` (a frame boundary), returning the last one's offset. */
  const readFrames = (base: number, limit?: number): number => {
    const starts = frameStarts(buf.subarray(base)).map((at) => base + at);
    let last = base;
    for (let i = 0; i < starts.length; i++) {
      if (limit !== undefined && i >= limit) break;
      const start = starts[i] as number;
      const next = starts[i + 1];
      const text = frameText(buf, start, next ?? buf.length);
      if (text !== null) applyLines(text, seen);
      last = start;
    }
    return last;
  };

  if (cached && cached.size < buf.length && cached.tail <= buf.length) {
    // Only what was appended since the last read, the tail frame again so a
    // title or turn written in it is not lost.
    const tail = readFrames(cached.tail);
    const summary = merged(cached.summary, seen);
    logs.set(path, { size: buf.length, tail, summary });
    return summary;
  }

  const starts = frameStarts(buf);
  const first = starts[0];
  if (first === undefined) return null;
  const head = frameText(buf, first, starts[1] ?? buf.length);
  if (head === null) return null;
  const header = headerOf(head);
  if (!header) return null;
  const base: SessionSummary = {
    id: header.id,
    title: null,
    cwd: header.cwd,
    createdAt: header.createdAt,
    updatedAt: header.createdAt,
    running: false,
  };
  readFrames(0, HEAD_FRAMES);
  for (const start of starts.slice(-TAIL_FRAMES)) {
    const next = starts[starts.indexOf(start) + 1];
    const text = frameText(buf, start, next ?? buf.length);
    if (text !== null) applyLines(text, seen);
  }
  const summary = merged(base, seen);
  const tail = starts[starts.length - 1] as number;
  logs.set(path, { size: buf.length, tail, summary });
  return header.subagent ? null : summary;
}

/**
 * The DSH sessions a DSH process has open right now on this computer: each
 * locked session directory's summary. A subagent's session folds into its
 * parent's, so only top-level sessions are listed.
 */
export async function listOpenDshSessions(
  env: NodeJS.ProcessEnv = process.env,
): Promise<DshSessionView[]> {
  const root = join(dshHome(env), "sessions");
  let cwds: string[];
  try {
    cwds = await readdir(root);
  } catch {
    return [];
  }
  const out: DshSessionView[] = [];
  for (const cwdDir of cwds) {
    let ids: string[];
    try {
      ids = await readdir(join(root, cwdDir));
    } catch {
      continue;
    }
    for (const id of ids) {
      const dir = join(root, cwdDir, id);
      const lock = join(dir, "session.lock");
      const log = join(dir, "session.v4.jsonl.zstd");
      if (!(await sessionLockHeld(lock))) continue;
      let size: number;
      try {
        size = (await stat(log)).size;
      } catch {
        continue;
      }
      let summary: SessionSummary | null;
      try {
        summary = await readSessionLog(log, size);
      } catch {
        continue;
      }
      if (!summary) continue;
      const cwd = summary.cwd;
      out.push({
        id: summary.id,
        title: summary.title,
        cwd,
        project: cwd ? (cwd.replace(/\/+$/, "").split("/").pop() ?? cwd) : "",
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        running: summary.running,
      });
    }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}
