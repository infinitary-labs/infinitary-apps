import * as path from "node:path";
import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  type Transferable,
  Worker,
} from "node:worker_threads";
import { HELPER_CONVERSATION, HELPER_FACTS } from "./sessionHelpers";

/**
 * The thread that brings the app's copies of the Claude client's
 * transcripts up to the client's files (`SessionRecordStore.mirror`,
 * docs/claude-client.md "The record"). A pass reads what the client
 * appended and appends it to the copy; on a slow disk each of those calls
 * can wait for seconds, and on the main thread every wait held the whole
 * app (INF-14708's lab and the alpha.205 freeze record, where copy appends
 * were the largest named stall).
 *
 * - One thread runs every pass, one at a time, so a copy has one writer
 *   and two passes never append the same bytes.
 * - The passes nobody waits for are handed to the thread one at a time, in
 *   the order asked, so the one pass the main thread waits for (the seat's
 *   turn close) runs behind one other pass at most, never behind every
 *   crewmate's copy asked before it.
 * - The copies of a session's helpers wait behind every other pass, each
 *   helper a pass of its own, so a session with hundreds of them never
 *   holds up a conversation's copy for longer than one helper's.
 * - The thread calls the file system itself, never through Node's shared
 *   file pool, so a copy waiting on the disk holds up no other file read.
 * - A pass appends only to the copy it measured: one written again whole
 *   meanwhile (the outside-words pass renames a new file into place) or
 *   removed is measured again, so the copy stays a byte prefix of the
 *   client's file.
 * - A pass handed on keeps its process alive until it is answered, as a
 *   pending file write would, and an idle thread keeps none alive: a plain
 *   Node process that used it ends on its own once its last pass is
 *   answered, and not before. A process ended mid-pass leaves the copy a
 *   prefix, which the next run's first pass extends.
 */

export type SessionMirrorOutcome =
  /** The copy now holds the client's file up to this many bytes. */
  | { kind: "copied"; bytes: number }
  /** The client has no file for the session (yet, or any more); the copy is untouched. */
  | { kind: "no-source" }
  /** The client's file no longer extends the copy; the copy is left as it was. */
  | { kind: "diverged" };

/** The helpers' files one look found to copy: conversations that grew, and facts files written since. */
type HelpersGrown = { conversations: string[]; facts: string[] };

/** What a look at a session's helpers came to. */
export type HelpersOutcome = {
  /** Files brought up to the client's. */
  copied: number;
  /** Conversations whose file no longer extends their copy, which was left as it was. */
  diverged: number;
  /** Files that could not be copied, each tried again at the next look. */
  failed: number;
  /** Why the first of those failed. */
  error?: string;
};

/** Runs copy passes for the stores of this process. */
export type SessionCopier = {
  pass(source: string, target: string): Promise<SessionMirrorOutcome>;
  /**
   * Brings the copies of a session's helpers in the folder `target` up to
   * the client's in `source`: each conversation that grew by a pass of its
   * own, each facts file written since its copy whole. It reads no file of
   * a helper that did not change, and copies nothing while the session's
   * own copy, `main`, is not there, so a record removed meanwhile is not
   * made again.
   */
  helpers(source: string, target: string, main: string): Promise<HelpersOutcome>;
  /**
   * The same pass, with the main thread waiting for it: only for a read
   * that must see the copy whole at once and cannot wait (the seat's turn
   * close, `servedState`). It runs behind the one pass the thread has in
   * hand, if any. Throws when the pass takes longer than `waitMs`.
   */
  passWaiting(source: string, target: string, waitMs?: number): SessionMirrorOutcome;
};

/** How much of the copy's tail a pass compares before it extends it. */
export const PREFIX_CHECK_BYTES = 4096;

/** How long a waiting pass holds the main thread at most; the copy is then read as it stands. */
export const COPY_WAIT_MS = 5_000;

/** A copy written again whole this many times during one pass is left to the next pass. */
const MEASURES = 3;

/**
 * The pass, as plain JavaScript a worker thread evaluates
 * (`new Worker(..., { eval: true })`), like the helper's outbox writer: it
 * needs no built file of its own, and a test can run it on its own thread.
 */
const CORE = `
function sessionCopier(fs, path, prefixBytes, measures, helperNames) {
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
  function sizeOf(file) {
    try {
      return fs.statSync(file).size;
    } catch (error) {
      if (error && error.code === "ENOENT") return 0;
      throw error;
    }
  }
  function tailOf(file, size, span) {
    let fd;
    try {
      fd = fs.openSync(file, "r");
    } catch (error) {
      if (error && error.code === "ENOENT") return undefined;
      throw error;
    }
    try {
      return readAt(fd, size - span, span);
    } finally {
      fs.closeSync(fd);
    }
  }
  function statOf(file) {
    try {
      return fs.lstatSync(file);
    } catch (error) {
      if (error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }
  function grown(source, target, main) {
    const found = { conversations: [], facts: [] };
    if (!statOf(main)) return found;
    let names;
    try {
      names = fs.readdirSync(source);
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return found;
      throw error;
    }
    for (const name of names.sort()) {
      const conversation = new RegExp(helperNames.conversation).test(name);
      if (!conversation && !new RegExp(helperNames.facts).test(name)) continue;
      const theirs = statOf(path.join(source, name));
      if (!theirs || !theirs.isFile()) continue;
      const ours = statOf(path.join(target, name));
      if (conversation) {
        if (theirs.size > (ours ? ours.size : 0)) found.conversations.push(name);
      } else if (!ours || theirs.mtimeMs > ours.mtimeMs + 1) found.facts.push(name);
    }
    return found;
  }
  // A facts file is small and the client replaces it whole, so its copy is
  // replaced whole too, and carries the time of the file it was read from:
  // one the client writes again while it is read is newer and copied next.
  function facts(source, target, main) {
    const theirs = statOf(source);
    if (!theirs) return { kind: "no-source" };
    const bytes = fs.readFileSync(source);
    if (!statOf(main)) return { kind: "no-source" };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const part = target + ".part";
    fs.writeFileSync(part, bytes);
    fs.utimesSync(part, theirs.mtimeMs / 1000, theirs.mtimeMs / 1000);
    fs.renameSync(part, target);
    return { kind: "copied", bytes: bytes.length };
  }
  function pass(source, target, main) {
    for (let measure = 0; measure < measures; measure++) {
      let input;
      try {
        input = fs.openSync(source, "r");
      } catch (error) {
        if (error && error.code === "ENOENT") return { kind: "no-source" };
        throw error;
      }
      try {
        const copied = sizeOf(target);
        const available = fs.fstatSync(input).size;
        if (available < copied) return { kind: "diverged" };
        if (copied > 0) {
          const span = Math.min(copied, prefixBytes);
          const tail = tailOf(target, copied, span);
          // Removed since it was measured: measure again.
          if (!tail) continue;
          if (!readAt(input, copied - span, span).equals(tail)) return { kind: "diverged" };
        }
        if (available === copied) return { kind: "copied", bytes: copied };
        const fresh = readAt(input, copied, available - copied);
        if (main !== undefined && !statOf(main)) return { kind: "no-source" };
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const output = fs.openSync(target, "a");
        try {
          // This thread is the copy's only appender, so another size means
          // the copy was written again whole or removed since it was
          // measured: measure both files again.
          if (fs.fstatSync(output).size !== copied) continue;
          let written = 0;
          while (written < fresh.length)
            written += fs.writeSync(output, fresh, written, fresh.length - written);
        } finally {
          fs.closeSync(output);
        }
        return { kind: "copied", bytes: copied + fresh.length };
      } finally {
        fs.closeSync(input);
      }
    }
    throw new Error("the copy was written again whole during every measure of the pass");
  }
  return { pass, grown, facts };
}
`;

const THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const copier = sessionCopier(require("node:fs"), require("node:path"), workerData.prefixBytes, workerData.measures, workerData.helperNames);
parentPort.on("message", (ask) => {
  let answer;
  try {
    answer = { id: ask.id, outcome: copier[ask.run || "pass"](ask.source, ask.target, ask.main) };
  } catch (error) {
    answer = { id: ask.id, error: error && error.message ? error.message : String(error) };
  }
  if (!ask.port) {
    parentPort.postMessage(answer);
    return;
  }
  ask.port.postMessage(answer);
  ask.port.close();
  Atomics.store(ask.signal, 0, 1);
  Atomics.notify(ask.signal, 0);
});
`;

/** A pass handed to the thread; a waiting pass carries the port and signal it answers on. */
export type CopyAsk = {
  id: number;
  source: string;
  target: string;
  /** What the thread runs for it, a copy pass unless named. */
  run?: "grown" | "facts";
  /** The session's own copy, which must be there for a helper's to be written. */
  main?: string;
  port?: MessagePort;
  signal?: Int32Array;
};

/** The thread's answer to a pass. */
export type CopyAnswer = {
  id: number;
  outcome?: SessionMirrorOutcome | HelpersGrown;
  error?: string;
};

/** What the copier hears from its thread. */
export type CopyThreadEvents = {
  answered(answer: CopyAnswer): void;
  lost(why: string): void;
};

/** A started thread, as the copier hands it passes: a real worker, or a test's stand-in for one. */
export type CopyWorker = { post(ask: CopyAsk, transferList?: readonly Transferable[]): void };

/** A pass asked without waiting, until the thread answers it. */
type Ask = CopyAsk & {
  resolve: (outcome: SessionMirrorOutcome | HelpersGrown) => void;
  reject: (error: Error) => void;
};

const HELPER_NAMES = { conversation: HELPER_CONVERSATION.source, facts: HELPER_FACTS.source };

/** The pass run in place, on the calling thread: for a test that steps it with the real file system. */
export function sessionCopierCore(fs: typeof import("node:fs")): {
  pass(source: string, target: string, main?: string): SessionMirrorOutcome;
  grown(source: string, target: string, main: string): HelpersGrown;
  facts(source: string, target: string, main: string): SessionMirrorOutcome;
} {
  // i18n-exempt: the copier's own source, which no person reads
  return new Function(`${CORE}\nreturn sessionCopier;`)()(
    fs,
    path,
    PREFIX_CHECK_BYTES,
    MEASURES,
    HELPER_NAMES,
  );
}

function startCopyWorker(events: CopyThreadEvents): CopyWorker {
  const worker = new Worker(`${CORE}\n${THREAD}`, {
    eval: true,
    workerData: {
      prefixBytes: PREFIX_CHECK_BYTES,
      measures: MEASURES,
      helperNames: HELPER_NAMES,
    },
  });
  // Passes handed on that answer through the "message" event; a waiting
  // pass answers on its own port, to a main thread held until it does.
  let unanswered = 0;
  worker.on("message", (answer: CopyAnswer) => {
    if (--unanswered === 0) worker.unref();
    events.answered(answer);
  });
  worker.on("error", (error) => events.lost(error.message));
  // i18n-exempt: a line in the app's own log, read in English like its others
  worker.on("exit", () => events.lost("the transcript copy thread stopped"));
  // After the listeners: adding a worker's first "message" listener refs it
  // again in Node, and an idle thread must keep no process alive.
  worker.unref();
  return {
    post: (ask, transferList) => {
      if (!ask.port && unanswered++ === 0) worker.ref();
      worker.postMessage(ask, transferList);
    },
  };
}

export class SessionCopyThread implements SessionCopier {
  private worker: CopyWorker | undefined;
  private id = 0;
  /** The pass asked without waiting that the thread holds: one at most. */
  private inHand: Ask | undefined;
  /** Passes asked without waiting and not yet handed to the thread, oldest first. */
  private readonly queued: Ask[] = [];
  /** The helpers' passes among them, handed on only while no other waits. */
  private readonly helpersQueued: Ask[] = [];

  constructor(private readonly start: (events: CopyThreadEvents) => CopyWorker = startCopyWorker) {}

  pass(source: string, target: string): Promise<SessionMirrorOutcome> {
    return this.ask(this.queued, { source, target }) as Promise<SessionMirrorOutcome>;
  }

  async helpers(source: string, target: string, main: string): Promise<HelpersOutcome> {
    const helper = (ask: Omit<CopyAsk, "id">) => this.ask(this.helpersQueued, { ...ask, main });
    const grown = (await helper({ run: "grown", source, target })) as HelpersGrown;
    const outcome: HelpersOutcome = { copied: 0, diverged: 0, failed: 0 };
    const copy = async (name: string, run?: "facts") => {
      const ask = { source: path.join(source, name), target: path.join(target, name) };
      try {
        const copied = (await helper({
          ...ask,
          ...(run ? { run } : {}),
        })) as SessionMirrorOutcome;
        if (copied.kind === "copied") outcome.copied += 1;
        else if (copied.kind === "diverged") outcome.diverged += 1;
      } catch (caught) {
        outcome.failed += 1;
        outcome.error ??= caught instanceof Error ? caught.message : String(caught);
      }
    };
    await Promise.all([
      ...grown.conversations.map((name) => copy(name)),
      ...grown.facts.map((name) => copy(name, "facts")),
    ]);
    return outcome;
  }

  private ask(line: Ask[], ask: Omit<CopyAsk, "id">): Promise<SessionMirrorOutcome | HelpersGrown> {
    return new Promise((resolve, reject) => {
      line.push({ ...ask, id: ++this.id, resolve, reject });
      // Asks queue only while one is in hand, so with none in hand this
      // hands on the ask just made, and a thread that cannot start
      // rejects it here.
      this.handOn();
    });
  }

  passWaiting(source: string, target: string, waitMs = COPY_WAIT_MS): SessionMirrorOutcome {
    const worker = this.started();
    const id = ++this.id;
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    try {
      worker.post({ id, source, target, port: port2, signal }, [port2]);
      Atomics.wait(signal, 0, 0, waitMs);
      const answer = receiveMessageOnPort(port1)?.message as CopyAnswer | undefined;
      if (!answer) throw new Error(`the transcript copy took longer than ${waitMs} ms`);
      if (answer.error !== undefined) throw new Error(answer.error);
      return answer.outcome as SessionMirrorOutcome;
    } finally {
      port1.close();
    }
  }

  /** Hand the thread the oldest pass asked without waiting, a helper's last, once it holds none. */
  private handOn(): void {
    if (this.inHand) return;
    const next = this.queued.shift() ?? this.helpersQueued.shift();
    if (!next) return;
    const worker = this.started();
    this.inHand = next;
    const { resolve: _resolve, reject: _reject, ...ask } = next;
    worker.post(ask);
  }

  private started(): CopyWorker {
    if (this.worker) return this.worker;
    const worker = this.start({
      // A waiting pass answers on its own port, so every answer here is the pass in hand.
      answered: (answer) => {
        const ask = this.inHand;
        if (this.worker !== worker || !ask || ask.id !== answer.id) return;
        this.inHand = undefined;
        if (answer.error !== undefined) ask.reject(new Error(answer.error));
        else ask.resolve(answer.outcome as SessionMirrorOutcome);
        this.handOn();
      },
      lost: (why) => {
        if (this.worker !== worker) return;
        this.worker = undefined;
        const asked = [
          ...(this.inHand ? [this.inHand] : []),
          ...this.queued.splice(0),
          ...this.helpersQueued.splice(0),
        ];
        this.inHand = undefined;
        // Every pass asked before the thread stopped fails with it, as one
        // already handed to it would; the next pass starts another thread.
        for (const ask of asked) ask.reject(new Error(why));
      },
    });
    this.worker = worker;
    return worker;
  }
}

let shared: SessionCopyThread | undefined;

/** The process's one copy thread, started at its first pass. */
export function sessionCopyThread(): SessionCopier {
  shared ??= new SessionCopyThread();
  return shared;
}
