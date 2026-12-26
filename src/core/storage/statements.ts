import Database, { type Statement } from "better-sqlite3";
import type { AppDatabase } from "./db";

const compiled = new WeakMap<AppDatabase, Map<string, Statement>>();

/**
 * A statement compiled once per database and reused, for a read the host
 * repeats many times a second. Compiling `SELECT *` on the wide task table
 * costs more than running it: crew status reads each live row on every
 * crew event, and recompiling those reads stalled the main process long
 * enough to delay keystrokes in the message box (INF-683). SQLite
 * recompiles a statement on its own when the schema changes under it.
 * Only for statements run to completion (`get`, `all`, `run`), never one
 * iterated, whose cursor a second caller would share.
 */
export function prepared(db: AppDatabase, sql: string): Statement {
  let statements = compiled.get(db);
  if (!statements) {
    statements = new Map();
    compiled.set(db, statements);
  }
  let statement = statements.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statements.set(sql, statement);
  }
  return statement;
}

/**
 * Moves with every row written on this connection and every commit another
 * makes to the file, so what a reader kept from the whole record stands
 * while this does. A write rolled back moves it too, which costs one reading.
 */
export function writeStamp(db: AppDatabase): string {
  // i18n-exempt: SQL, never shown to a person
  const written = prepared(db, "SELECT total_changes()").pluck().get();
  // i18n-exempt: SQL, never shown to a person
  const committed = prepared(db, "PRAGMA data_version").pluck().get();
  return `${written}:${committed}`;
}

/**
 * The record's tables that hold words from outside. Only these free their
 * space zeroed: to zero all the record frees would write each freed page
 * once more, by the gigabyte on the main thread for a purge or a dropped
 * index.
 */
export const OUTSIDE_WORD_TABLES = ["inbox", "schedule_runs", "plugin_kv"] as const;

const NAMES_ONE = new RegExp(`\\b(?:${OUTSIDE_WORD_TABLES.join("|")})\\b`);

const depths = new WeakMap<AppDatabase, number>();

const writes = new WeakMap<AppDatabase, number>();

/** Moves with every statement this connection ran that writes one of `OUTSIDE_WORD_TABLES`. */
export const outsideWordWrites = (db: AppDatabase): number => writes.get(db) ?? 0;

/**
 * Runs `work` with SQLite writing zeroes over whatever it frees. SQLite
 * reads this setting as the statement is compiled, not as it runs, so a kept
 * statement would switch nothing: each switch is compiled anew, about 4 µs.
 */
export function zeroed<T>(db: AppDatabase, work: () => T): T {
  const depth = depths.get(db) ?? 0;
  // i18n-exempt: SQL, never shown to a person
  if (depth === 0) db.exec("PRAGMA secure_delete = ON");
  depths.set(db, depth + 1);
  try {
    return work();
  } finally {
    depths.set(db, depth);
    // i18n-exempt: SQL, never shown to a person
    if (depth === 0) db.exec("PRAGMA secure_delete = OFF");
  }
}

/**
 * Opens the record's connection. Every statement that writes one of
 * `OUTSIDE_WORD_TABLES` frees its space zeroed, whichever store prepared it
 * and however small the change: a counter that grows by a byte moves the
 * whole row and leaves its old copy behind. A page such a table gives up is
 * another table's next, where no later pass (`FreedWords`) finds it, so it
 * has to be clear as it is freed.
 */
export function openRecord(path: string): AppDatabase {
  const db = new Database(path);
  const prepare = (source: string) =>
    Database.prototype.prepare.call(db, source) as Statement<unknown[]>;
  db.prepare = ((source: string) => {
    const statement = prepare(source);
    if (statement.readonly || !NAMES_ONE.test(source)) return statement;
    const { run, get, all } = statement;
    const write = <T>(work: () => T): T => {
      writes.set(db, outsideWordWrites(db) + 1);
      return zeroed(db, work);
    };
    statement.run = (...params) => write(() => run.apply(statement, params));
    statement.get = (...params) => write(() => get.apply(statement, params));
    statement.all = (...params) => write(() => all.apply(statement, params));
    return statement;
  }) as AppDatabase["prepare"];
  return db;
}
