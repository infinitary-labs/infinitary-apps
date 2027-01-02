import * as path from "node:path";
import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from "node:worker_threads";
import { background } from "../background";

/**
 * The thread that saves what a running turn says to its session file: Pi's
 * messages (`saveMessagesWith`, docs/architecture.md, "Saving an open
 * conversation") and Antigravity's record. While other programs write heavily
 * to the same disk, one such append can wait for seconds, and on the main
 * thread every wait held the whole app (#3070).
 *
 * - One thread runs every save, in the order asked, so a file has one writer
 *   and its lines keep their order.
 * - The thread calls the file system itself, never through Node's shared
 *   file pool, so a save waiting on the disk holds up no other file read.
 * - A save that fails is taken back out of the file, so what follows it
 *   never joins half a line. What the disk refuses to take back too goes to
 *   the file's owner (`RefusedUndo`), whose next write takes it back first.
 * - A save asked for keeps its process alive until it is answered, as a
 *   pending file write would, and an idle thread keeps none alive.
 */

/** What a refused save left in `file`: all of it when `first`, else what follows `offset`. */
export type RefusedUndo = { file: string; first: boolean; offset: number };

/** What one save adds to its session file. */
export type SessionSave = {
  file: string;
  text: string;
  /** The save makes the file, and fails when it is already there. */
  first?: boolean;
  /** What an earlier save could not take back: this one does, or is refused and writes nothing. */
  undo?: RefusedUndo;
};

/**
 * Where the saved text starts in the file, in bytes, or why the file does not
 * hold it, with what is still to be taken back before its owner's next write.
 */
export type SessionSaveOutcome = { offset: number } | { error: Error; undo?: RefusedUndo };

/** A save asked for: `wait` holds the calling thread until its outcome was told. */
export type AskedSave = { wait(): void };

/**
 * How long `wait` holds the main thread at most. The longest a busy disk held
 * a conversation's save on record is 14 s; past this the thread is taken for
 * lost, and its saves fail.
 */
const WAIT_MS = 60_000;

/**
 * The save, as plain JavaScript a worker thread evaluates
 * (`new Worker(..., { eval: true })`), like the transcript copier's pass: it
 * needs no built file of its own.
 */
const CORE = `
function sessionSaver(fs, path) {
  function takeBack(undo) {
    if (undo.first) fs.rmSync(undo.file, { force: true });
    // By its path: Windows cuts no file through a descriptor opened to append.
    else if (fs.existsSync(undo.file)) fs.truncateSync(undo.file, undo.offset);
  }
  return function save({ file, bytes, first = false, undo }) {
    if (undo) {
      try {
        takeBack(undo);
      } catch (error) {
        throw Object.assign(error, { undo });
      }
    }
    if (first) fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, first ? "wx" : "a");
    let offset = first ? 0 : undefined;
    try {
      try {
        offset ??= fs.fstatSync(fd).size;
        fs.writeFileSync(fd, bytes);
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (offset === undefined) throw error;
      const left = { file, first, offset };
      try {
        takeBack(left);
      } catch {
        // The file's owner keeps it for its next write, here or on its own thread.
        error.undo = left;
      }
      throw error;
    }
    return offset;
  };
}
`;

const THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const save = sessionSaver(require("node:fs"), require("node:path"));
parentPort.on("message", (ask) => {
  let answer;
  try {
    answer = { id: ask.id, offset: save(ask) };
    // Let go now: a picture's megabytes would wait for this idle thread's next collection.
    ask.bytes.buffer.transfer(0);
  } catch (error) {
    answer = {
      id: ask.id,
      error: error && error.message ? error.message : String(error),
      code: error && typeof error.code === "string" ? error.code : undefined,
      undo: error ? error.undo : undefined,
    };
  }
  workerData.answers.postMessage(answer);
  // After the answer is on its way, so a main thread woken by this always finds it.
  Atomics.add(workerData.answered, 0, 1);
  Atomics.notify(workerData.answered, 0);
});
`;

/** The save as the thread runs it, for a test to run on its own thread with a file system it chooses. */
export function sessionSaverCore(
  fs: typeof import("node:fs"),
): (ask: Omit<SessionSave, "text"> & { bytes: Uint8Array }) => number {
  // i18n-exempt: the saver's own source, which no person reads
  return new Function(`${CORE}\nreturn sessionSaver;`)()(fs, path);
}

type Answer =
  | { id: number; offset: number }
  | { id: number; error: string; code?: string; undo?: RefusedUndo };

type Pending = {
  file: string;
  undo: RefusedUndo | undefined;
  settled: (outcome: SessionSaveOutcome) => void;
  /** Told once this save, and so every save asked before it, was told. */
  after: (() => void)[];
};

/** A started thread, and how it answers: `answered` counts its answers, for a main thread that waits. */
type Live = { worker: Worker; answers: MessagePort; answered: Int32Array };

export class SessionSaveThread {
  private live: Live | undefined;
  private id = 0;
  /** Saves asked and not yet told, oldest first. */
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly program: string = `${CORE}\n${THREAD}`) {}

  /**
   * Saves `ask` on the thread and tells `settled` its outcome once, never
   * before this returns. Throws when no thread can start.
   */
  save(ask: SessionSave, settled: (outcome: SessionSaveOutcome) => void): AskedSave {
    const live = this.started();
    const id = ++this.id;
    const { text, ...where } = ask;
    // An encoder's bytes, unlike a small Buffer's, are in memory of their own, which can be given away.
    const bytes = new TextEncoder().encode(text);
    live.worker.postMessage({ id, ...where, bytes }, [bytes.buffer]);
    if (this.pending.size === 0) live.worker.ref();
    this.pending.set(id, { file: ask.file, undo: ask.undo, settled, after: [] });
    return { wait: () => this.wait(id) };
  }

  /**
   * Resolves once no save of `file`, or of any file, is pending, those its
   * owner asked for as it was told of an earlier one included; undefined when
   * none is.
   */
  settling(file?: string): Promise<void> | undefined {
    const last = [...this.pending.values()].findLast(
      (save) => file === undefined || save.file === file,
    );
    return last && new Promise((resolve) => last.after.push(() => resolve(this.settling(file))));
  }

  private wait(id: number): void {
    const until = performance.now() + WAIT_MS;
    while (this.live && this.pending.has(id)) {
      const live = this.live;
      // Read before the answers are taken, so one that comes in between ends the wait at once.
      const answered = Atomics.load(live.answered, 0);
      this.take(live);
      if (!this.pending.has(id)) return;
      const left = until - performance.now();
      if (left > 0) Atomics.wait(live.answered, 0, answered, left);
      else {
        background.start("stop-session-save-thread", live.worker.terminate());
        // i18n-exempt: a line in the app's own log, read in English like its others
        this.lost(live, `a session save took longer than ${WAIT_MS} ms`);
      }
    }
  }

  /** Tells every answer the thread gave that the event loop has not brought yet. */
  private take(live: Live): void {
    for (;;) {
      const next = receiveMessageOnPort(live.answers);
      if (!next) return;
      this.tell(live, next.message as Answer);
    }
  }

  private tell(live: Live, answer: Answer): void {
    const save = this.pending.get(answer.id);
    if (!save) return;
    this.pending.delete(answer.id);
    if (this.pending.size === 0) live.worker.unref();
    this.settle(
      save,
      "error" in answer
        ? {
            error: Object.assign(new Error(answer.error), { code: answer.code }),
            undo: answer.undo,
          }
        : { offset: answer.offset },
    );
  }

  /** Whoever waits for the save goes on even when its owner throws at the outcome. */
  private settle(save: Pending, outcome: SessionSaveOutcome): void {
    try {
      save.settled(outcome);
    } finally {
      for (const done of save.after) done();
    }
  }

  private lost(live: Live, why: string): void {
    if (this.live !== live) return;
    this.take(live);
    this.live = undefined;
    live.answers.close();
    const saves = [...this.pending.values()];
    this.pending.clear();
    for (const save of saves) this.settle(save, { error: new Error(why), undo: save.undo });
  }

  private started(): Live {
    if (this.live) return this.live;
    const { port1: answers, port2 } = new MessageChannel();
    const answered = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(this.program, {
      eval: true,
      workerData: { answers: port2, answered },
      transferList: [port2],
    });
    const live = { worker, answers, answered };
    answers.on("message", (answer: Answer) => this.tell(live, answer));
    worker.on("error", (error) => this.lost(live, error.message));
    // i18n-exempt: a line in the app's own log, read in English like its others
    worker.on("exit", () => this.lost(live, "the session save thread stopped"));
    // After the listeners: adding a port's or a worker's first listener refs it
    // in Node. Only the worker keeps the process alive, while a save is pending,
    // so a thread that dies is still heard of.
    answers.unref();
    worker.unref();
    this.live = live;
    return live;
  }
}

let shared: SessionSaveThread | undefined;

/** The process's one save thread, started at its first save. */
export function sessionSaveThread(): SessionSaveThread {
  shared ??= new SessionSaveThread();
  return shared;
}
