import { Worker } from "node:worker_threads";
import type { JsonRecord } from "./sessionReader";

/**
 * The whole lines a read apart took (`SessionLinesThread.lines`): the byte
 * just past the last of them, the digest of their bytes (`ReadPart`), and
 * each line's entry with its strings cut to `KEPT_CHARS`.
 */
export type LinesApart = { through: number; digest: string; entries: JsonRecord[] };

/**
 * A part of a file as it was read: the SHA-256 of its bytes, in hex, from
 * where the part before it ends, or the file's start, to byte `to`.
 */
export type ReadPart = { to: number; digest: string };

/**
 * How many characters of each string an entry read apart keeps: enough for
 * every id, type and time, while a long result or picture costs the main
 * thread nothing to receive.
 */
const KEPT_CHARS = 1024;

/**
 * The thread, as plain JavaScript a worker thread evaluates
 * (`new Worker(..., { eval: true })`), like the transcript copy's pass: it
 * needs no built file of its own. A file it cannot open answers null. An
 * ask longer than a slice gives the other asks a turn before each further
 * slice, so a long record holds another session's ask up by one slice of
 * each, never by its whole length; one line's parse is the one part that
 * cannot be split.
 */
const THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const crypto = require("node:crypto");
const SLICE = 8 * 1024 * 1024;
const turn = () => new Promise((resolve) => setImmediate(resolve));
function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const count = fs.readSync(fd, buffer, read, length - read, position + read);
    if (count === 0) break;
    read += count;
  }
  return buffer.subarray(0, read);
}
function cut(value) {
  if (typeof value === "string") return value.length > workerData.kept ? value.slice(0, workerData.kept) : value;
  if (Array.isArray(value)) return value.map(cut);
  if (value && typeof value === "object") {
    const kept = {};
    for (const key of Object.keys(value)) kept[key] = cut(value[key]);
    return kept;
  }
  return value;
}
async function opened(path, work) {
  let fd;
  try {
    fd = fs.openSync(path, "r");
  } catch {
    return null;
  }
  try {
    return await work(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function lines({ path, from, max }) {
  return opened(path, async (fd) => {
    const { size } = fs.fstatSync(fd);
    const pieces = [];
    let length = 0;
    let end = -1;
    for (let at = from; at < size && end < 0; ) {
      if (pieces.length > 0) await turn();
      const piece = readAt(fd, at, Math.min(pieces.length === 0 ? max : SLICE, size - at));
      if (piece.length === 0) break;
      const last = piece.lastIndexOf(10);
      if (last >= 0) end = length + last;
      pieces.push(piece);
      length += piece.length;
      at += piece.length;
    }
    if (end < 0) return { through: from, digest: "", entries: [] };
    const bytes = Buffer.concat(pieces, length);
    const digest = crypto.createHash("sha256").update(bytes.subarray(0, end + 1)).digest("hex");
    const entries = [];
    for (let start = 0, stop = bytes.indexOf(10); stop >= 0; start = stop + 1, stop = bytes.indexOf(10, start)) {
      const text = bytes.toString("utf8", start, stop).trim();
      if (!text) continue;
      try {
        const entry = JSON.parse(text);
        if (entry && typeof entry === "object" && !Array.isArray(entry)) entries.push(cut(entry));
      } catch {}
    }
    return { through: from + end + 1, digest, entries };
  });
}
function same({ path, parts }) {
  return opened(path, async (fd) => {
    const whole = crypto.createHash("sha256");
    let at = 0;
    for (const part of parts) {
      const own = crypto.createHash("sha256");
      while (at < part.to) {
        if (at > 0) await turn();
        const piece = readAt(fd, at, Math.min(SLICE, part.to - at));
        if (piece.length === 0) return false;
        own.update(piece);
        whole.update(piece);
        at += piece.length;
      }
      if (own.digest("hex") !== part.digest) return false;
    }
    return whole.digest("hex");
  });
}
parentPort.on("message", async (ask) => {
  let answer;
  try {
    answer = { id: ask.id, value: await (ask.kind === "lines" ? lines(ask) : same(ask)) };
  } catch (error) {
    answer = { id: ask.id, error: String((error && error.message) || error) };
  }
  parentPort.postMessage(answer);
});
`;

type Ask =
  | { kind: "lines"; path: string; from: number; max: number }
  | { kind: "same"; path: string; parts: readonly ReadPart[] };
type Answer = { id: number; value?: unknown; error?: string };
type Asked = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/**
 * A session file read and parsed on a thread of its own, for a reader that
 * must stop waiting at a time of its own while a long line is parsed. One
 * thread takes every ask, in turns of a slice each; it keeps the process
 * alive only while an ask is unanswered, and a thread that stops fails its
 * asks and is started again by the next.
 */
export class SessionLinesThread {
  private thread: { worker: Worker; asked: Map<number, Asked> } | undefined;
  private id = 0;

  /**
   * The whole lines of the file at `path` from byte `from`, in at most `max`
   * bytes, or where the line that starts there is longer, through it and
   * the whole lines read with its end; null when the file cannot be opened.
   */
  lines(path: string, from: number, max: number): Promise<LinesApart | null> {
    return this.ask({ kind: "lines", path, from, max }) as Promise<LinesApart | null>;
  }

  /**
   * Whether the file at `path` still holds `parts` as they were read: the
   * digest of all of them as one part when it does, false when it does not,
   * and null when the file cannot be opened.
   */
  same(path: string, parts: readonly ReadPart[]): Promise<string | false | null> {
    return this.ask({ kind: "same", path, parts }) as Promise<string | false | null>;
  }

  private ask(ask: Ask): Promise<unknown> {
    const thread = this.thread ?? this.start();
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      if (thread.asked.size === 0) thread.worker.ref();
      thread.asked.set(id, { resolve, reject });
      thread.worker.postMessage({ ...ask, id });
    });
  }

  private start(): { worker: Worker; asked: Map<number, Asked> } {
    const worker = new Worker(THREAD, { eval: true, workerData: { kept: KEPT_CHARS } });
    const thread = { worker, asked: new Map<number, Asked>() };
    worker.on("message", ({ id, value, error }: Answer) => {
      const asked = thread.asked.get(id);
      if (!asked) return;
      thread.asked.delete(id);
      if (thread.asked.size === 0) worker.unref();
      if (error === undefined) asked.resolve(value);
      else asked.reject(new Error(error));
    });
    const lost = (error: Error) => {
      if (this.thread === thread) this.thread = undefined;
      for (const asked of thread.asked.values()) asked.reject(error);
      thread.asked.clear();
    };
    worker.on("error", lost);
    // i18n-exempt: a reason a hook's read failed, never shown to a person
    worker.on("exit", () => lost(new Error("the session lines thread stopped")));
    // After the listeners: adding a worker's first "message" listener refs it
    // again in Node, and an idle thread must keep no process alive.
    worker.unref();
    this.thread = thread;
    return thread;
  }
}
