import { closeSync, openSync, readSync } from "node:fs";
import { ownInterval, REST_STEP_MS, type Repeat } from "../restClock";
import type { AppDatabase } from "./db";
import { type FoldedLog, type LogFolding, sqliteThread } from "./sqliteThread";

/** How long a log is, in frames, before it is folded back: SQLite's own threshold. */
export const LOG_FOLD_FRAMES = 1_000;

/**
 * How long the record's log is, in frames, when a commit on the main thread
 * folds it after all: 64 MB at SQLite's usual 4 KiB page, so a log the
 * thread never catches up with still ends.
 */
export const LOG_LIMIT_FRAMES = 16_000;

/** Folds in a row at most that writes overtook, so writes that never pause leave the thread to its other work. */
export const FOLDS_IN_A_ROW = 6;

/**
 * Has this writer cut the log's file back to `LOG_FOLD_FRAMES` pages, 4 MB at
 * SQLite's usual page, when it starts over a longer log. SQLite otherwise
 * keeps the file at the longest the log ever was, through a crash and a
 * restart too.
 *
 * A limit, not a truncating checkpoint: SQLite cuts only what follows the
 * first commit of the new log, whose every older frame is already in the
 * database's file, so the cut waits for no reader and for no fold. A
 * truncating checkpoint holds writers off while it folds and waits for every
 * reader, and it empties the log at a moment of its own, which `StandbyLogs`
 * must take for frames lost unread and answer with a new full copy.
 */
export function limitLogFile(db: AppDatabase): void {
  const pageSize = Number(db.pragma("page_size", { simple: true }));
  db.pragma(`journal_size_limit = ${LOG_FOLD_FRAMES * pageSize}`);
}

/** A log to be folded whole and cut: whom to tell, and when it may next be tried. */
type LogCut = { asked: Promise<void>; done: () => void; from: number };

const cuts = new WeakMap<AppDatabase, LogCut>();

/**
 * Asks whoever folds this writer's log, `foldLogOffThread` or the
 * `StandbyLogs` that took it over, to fold all of it soon and leave nothing
 * of it in the file, and resolves once that is done. Until then the log
 * still holds each page as it was before the writes since, a deleted word's
 * among them.
 */
export function cutLogSoon(db: AppDatabase): Promise<void> {
  const waiting = cuts.get(db);
  if (waiting) return waiting.asked;
  let done = () => {};
  const asked = new Promise<void>((resolve) => {
    done = resolve;
  });
  cuts.set(db, { asked, done, from: 0 });
  return asked;
}

/** Whether a log is to be folded however short it is, so that `cutFoldedLog` can cut it. */
export function logCutDue(db: AppDatabase): boolean {
  const cut = cuts.get(db);
  return cut !== undefined && performance.now() >= cut.from;
}

/**
 * Cuts a log asked for by `cutLogSoon`, for the owner of its folding to call
 * once every frame is in the database's file, and read by whoever reads the
 * log. Answers false when a write came in between, so it is folded again.
 *
 * SQLite starts a log over at the next commit after a whole fold and cuts
 * the file at that commit, so with the limit at none the file then holds that
 * commit alone. The commit made here writes `user_version` as it is, which
 * changes nothing. A read begun before the fold ended keeps the log from
 * starting over: the cut is tried again a step of the rest clock later.
 */
export function cutFoldedLog(db: AppDatabase): boolean {
  const cut = cuts.get(db);
  if (!cut) return true;
  const [log] = db.pragma("wal_checkpoint(NOOP)") as { log: number; checkpointed: number }[];
  if (log?.log !== log?.checkpointed) return false;
  const began = logStart(db);
  db.pragma("journal_size_limit = 0");
  try {
    db.pragma(`user_version = ${db.pragma("user_version", { simple: true })}`);
  } catch {
    // A disk too full for the commit, or another writer in the way, leaves the log as it was: tried again as below.
  } finally {
    limitLogFile(db);
  }
  if (logStart(db) === began) {
    cut.from = performance.now() + REST_STEP_MS;
    return true;
  }
  cuts.delete(db);
  cut.done();
  return true;
}

/**
 * What a log's header names it by, new each time SQLite starts it over.
 * SQLite holds no lock on the log's file, so closing it here drops none.
 */
function logStart(db: AppDatabase): string {
  const header = Buffer.alloc(24);
  const fd = openSync(`${db.name}-wal`, "r");
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  return header.toString("hex", 12);
}

export type LogFoldOptions = {
  /** The clock the looks run on; the app passes the rest clock's. */
  repeat?: Repeat;
  thread?: LogFolding;
  log?: (line: string) => void;
};

/**
 * Folds the record's write-ahead log back into its file on the database
 * thread. SQLite would do it inside the commit that finds the log
 * `LOG_FOLD_FRAMES` long, so about every thousandth page written, one
 * ordinary write of the record copied them all into the file and waited for
 * the disk, on the main thread.
 *
 * - A look that finds new writes asks the thread, which folds only a log of
 *   that same length, so a page written again and again still reaches the
 *   file about once a fold.
 * - SQLite starts a log over at the first write that finds all of it folded,
 *   so a fold that a write overtook is followed at once by another.
 * - SQLite's own fold stays as the limit: at `LOG_LIMIT_FRAMES`, and at its
 *   own threshold again from a fold that fails until one that does not, and
 *   once the looks stop.
 * - While copies are kept on other computers, their stream sets SQLite's
 *   threshold to 0 and has the log folded once it has read every frame
 *   (`StandbyLogs`), so the looks leave such a log alone.
 * - A log asked to be cut (`cutLogSoon`) is folded however short it is, and
 *   cut once it is folded whole.
 *
 * One connection folding while another writes needs SQLite 3.51.3 or later:
 * an earlier one can lose the write (https://www.sqlite.org/wal.html, "The
 * WAL-Reset Bug").
 *
 * Returns the stop, which resolves once a fold under way has ended.
 */
export function foldLogOffThread(
  db: AppDatabase,
  options: LogFoldOptions = {},
): () => Promise<void> {
  const thread = options.thread ?? sqliteThread();
  // i18n-exempt: SQL, never shown to a person
  const changes = db.prepare("SELECT total_changes()").pluck();
  const setThreshold = (frames: number) => db.pragma(`wal_autocheckpoint = ${frames}`);
  let stopped = false;
  let failing = false;
  /** The writes there were when a fold was last asked for. */
  let seen: number | undefined;
  let folding: Promise<void> | undefined;

  const ours = () => !stopped && db.open && db.pragma("wal_autocheckpoint", { simple: true }) !== 0;

  const fold = async () => {
    for (let asked = 0; asked < FOLDS_IN_A_ROW && ours(); asked++) {
      const written = changes.get() as number;
      seen = written;
      let left: FoldedLog;
      try {
        left = await thread.foldLog(db.name, logCutDue(db) ? 0 : LOG_FOLD_FRAMES);
      } catch (error) {
        if (!ours()) return;
        setThreshold(LOG_FOLD_FRAMES);
        // i18n-exempt: a log line, never shown to a person
        if (!failing) options.log?.(`[storage] the record folds its own log back: ${error}`);
        failing = true;
        return;
      }
      if (!ours()) return;
      setThreshold(LOG_LIMIT_FRAMES);
      failing = false;
      const readerHolds = left.folded < left.frames;
      if (!readerHolds && logCutDue(db)) {
        if (cutFoldedLog(db)) return;
        continue;
      }
      if (left.frames < LOG_FOLD_FRAMES || readerHolds || changes.get() === written) return;
    }
  };
  const look = () => {
    if (folding || !ours() || (changes.get() === seen && !logCutDue(db))) return;
    folding = fold().finally(() => {
      folding = undefined;
    });
  };
  if (ours()) setThreshold(LOG_LIMIT_FRAMES);
  const stopLooks = (options.repeat ?? ownInterval)(REST_STEP_MS, look);
  look();
  return async () => {
    stopLooks();
    if (ours()) setThreshold(LOG_FOLD_FRAMES);
    stopped = true;
    await folding;
  };
}
