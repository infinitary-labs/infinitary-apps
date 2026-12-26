import type { AppDatabase } from "./db";
import { cutLogSoon } from "./logFold";
import { type SqliteThread, sqliteThread } from "./sqliteThread";
import { OUTSIDE_WORD_TABLES, outsideWordWrites, prepared, zeroed } from "./statements";

/**
 * The bytes a deleted word leaves in the record's own files
 * (docs/task-retention.md, "The space deleted words leave"). SQLite frees
 * the space of a deleted or rewritten row without clearing it, so its words
 * stay readable in `firstmate.db` until something is written over them, and
 * in the write-ahead log until the log comes round again.
 *
 * `openRecord` has SQLite zero the space as it is freed; what is here clears
 * the bytes zeroing misses, those freed before it, and the log.
 */

type Table = (typeof OUTSIDE_WORD_TABLES)[number];

/**
 * Writes a table again from its own rows, so that its pages hold those and
 * nothing else. Zeroing alone leaves a word now and then: when SQLite shares
 * a full page's rows out among its neighbors it copies them and leaves the
 * first copies in the page's unused middle, where deleting the row no longer
 * finds them. A delete of every row at once clears each page whole, so all
 * of it is one step, about 5 ms for each MB the table holds.
 */
function rewriteTable(db: AppDatabase, table: Table): void {
  zeroed(db, () =>
    db.transaction(() => {
      // i18n-exempt: SQL, never shown to a person
      const read = db.prepare(`SELECT * FROM ${table}`).raw().safeIntegers();
      const rows = read.all();
      const columns = read.columns().map((column) => column.name);
      // i18n-exempt: SQL, never shown to a person
      db.prepare(`DELETE FROM ${table}`).run();
      const insert = db.prepare(
        // i18n-exempt: SQL, never shown to a person
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      );
      for (const row of rows) insert.run(row);
    })(),
  );
}

/**
 * A table of up to 4 MB is written again in one step, about 20 ms of the
 * main thread; a longer one is cleared page by page (`clearLeaves`), a few
 * milliseconds a turn.
 */
const SIZES = { wholeTablePages: 1_000, leavesATurn: 100 };

/** The text of each table's rows that is lengthened and put back to fill a page; no index holds it. */
const FILLED = { inbox: "payload", schedule_runs: "prompt", plugin_kv: "value" } as const;

/** The bytes the lengths SQLite keeps with a row may grow by as its text does. */
const LENGTH_BYTES = 3;

/** SQLite keeps a row's first bytes in the page up to its size less these, and the rest in other pages. */
const NOT_LOCAL_BYTES = 35;

/** A page of a table's rows: how many it holds, the first of them, and its bytes that hold none. */
type Leaf = { page: number; rows: number; first: number; used: number; unused: number };

/**
 * Clears the unused bytes of one page of rows: a row in it is lengthened
 * until the page is full and then put back, zeroed, as it was. The row stays
 * in the page both times, so SQLite shares nothing out among pages.
 */
function clearLeaf(db: AppDatabase, table: Table, pageSize: number, leaf: Leaf): void {
  const room =
    leaf.rows === 1 ? Math.min(leaf.unused, pageSize - NOT_LOCAL_BYTES - leaf.used) : leaf.unused;
  if (room <= LENGTH_BYTES) return;
  const column = FILLED[table];
  // i18n-exempt: SQL, never shown to a person
  const read = prepared(db, `SELECT ${column} FROM ${table} WHERE rowid = ?`).pluck();
  // i18n-exempt: SQL, never shown to a person
  const write = prepared(db, `UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
  const text = read.get(leaf.first) as string;
  write.run(text + " ".repeat(room - LENGTH_BYTES), leaf.first);
  write.run(text, leaf.first);
}

type Reader = Pick<SqliteThread, "all" | "through">;

/** The pages holding a table's rows, in the rows' own order, which is how each page's first row is known. */
async function leavesOf(thread: Reader, handle: number, table: Table): Promise<Leaf[]> {
  const pages = await thread.all(
    handle,
    // i18n-exempt: SQL, never shown to a person
    "SELECT pageno AS page, ncell AS rows, payload AS used, unused FROM dbstat WHERE name = ? AND pagetype = 'leaf' ORDER BY path",
    [table],
  );
  // i18n-exempt: SQL, never shown to a person
  const ids = await thread.all(handle, `SELECT rowid AS id FROM ${table} ORDER BY rowid`);
  let before = 0;
  return pages.flatMap((page) => {
    const first = ids[before]?.id;
    before += Number(page.rows);
    return first === undefined ? [] : [{ ...(page as Omit<Leaf, "first">), first: Number(first) }];
  });
}

/** Pages cleared in one turn: 1 MB at SQLite's usual page, a few milliseconds of the main thread. */
const PAGES_A_TURN = 256;

/** Between two such turns: the record's log grows by 5 MB a second at most, which its own folding keeps up with. */
const TURN_GAP_MS = 50;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** When the record's freed space was last cleared, and whether words were freed since. */
export type FreedWordsState = { clearedAt: number; owed: boolean };

export type FreedWordsOptions = {
  db: AppDatabase;
  /** Kept with the record, so a pass the app's end cut short is made again; none before the first pass. */
  state: { get: () => FreedWordsState | undefined; set: (state: FreedWordsState) => void };
  /** Whether the record may hold words from outside now. */
  holds: () => boolean;
  now: () => number;
  log: (line: string) => void;
  thread?: Reader & Pick<SqliteThread, "open" | "close">;
  /** The longest table written again in one step, and the pages of a longer one cleared a turn; a test's own. */
  sizes?: { wholeTablePages: number; leavesATurn: number };
  /** Waits between turns; a test's own waits for nothing. */
  pause?: (ms: number) => Promise<void>;
};

/**
 * Clears the space freed words leave: at once for the person's delete, at
 * most an hour later for words past their days, and once a day while the
 * record holds words from outside, for a value a panel wrote over or a
 * message a turn finished with. A record's first pass also clears every page
 * that was free before the app zeroed what it frees.
 */
export class FreedWords {
  private pass: Promise<void> | undefined;
  /** How often words were freed, so a pass tells those freed while it ran. */
  private frees = 0;

  constructor(private readonly options: FreedWordsOptions) {}

  /** Words from outside were deleted from the record, or are about to be. */
  freed(): void {
    this.frees += 1;
    const state = this.options.state.get();
    if (state && !state.owed) this.options.state.set({ ...state, owed: true });
  }

  /** Runs `work`, whose writes to the tables that hold words from outside, if any, delete some of them. */
  freeing<T>(work: () => T): T {
    const { db } = this.options;
    const written = outsideWordWrites(db);
    try {
      return work();
    } finally {
      if (outsideWordWrites(db) !== written) this.freed();
    }
  }

  /** Clears the space when that is due, and answers the pass this began; asked each minute. */
  look(): Promise<void> | undefined {
    if (this.pass) return;
    const state = this.options.state.get();
    if (state) {
      if (!state.owed && !this.options.holds()) return;
      const since = this.options.now() - state.clearedAt;
      // A clock set back since then counts as due.
      if (since >= 0 && since < (state.owed ? HOUR_MS : DAY_MS)) return;
    }
    return this.clear();
  }

  /** Clears it now, after a pass already under way: that one may have passed the words by. */
  clear(): Promise<void> {
    const pass = (this.pass ?? Promise.resolve())
      .then(() => this.run())
      .catch((error: unknown) =>
        // i18n-exempt: a log line, never shown to a person
        this.options.log(`[storage] freed words are still in the record's files: ${error}`),
      )
      .finally(() => {
        if (this.pass === pass) this.pass = undefined;
      });
    this.pass = pass;
    return pass;
  }

  private async run(): Promise<void> {
    const { db, state, now } = this.options;
    if (!db.open) return;
    const frees = this.frees;
    if (!state.get()) await this.clearFreePages();
    const thread = this.options.thread ?? sqliteThread();
    // i18n-exempt: SQL, never shown to a person
    const handle = await thread.open(db.name, "PRAGMA query_only = ON");
    try {
      for (const table of OUTSIDE_WORD_TABLES) await this.clearTable(thread, handle, table);
    } finally {
      await thread.close(handle);
    }
    if (!db.open) return;
    await cutLogSoon(db);
    if (db.open) state.set({ clearedAt: now(), owed: this.frees !== frees });
  }

  /** Every read here runs on the database thread first, so the main thread's own waits for no disk. */
  private async clearTable(thread: Reader, handle: number, table: Table): Promise<void> {
    const { db } = this.options;
    // i18n-exempt: SQL, never shown to a person
    const pages = await thread.through(handle, "SELECT pageno FROM dbstat WHERE name = ?", [table]);
    // i18n-exempt: SQL, never shown to a person
    await thread.through(handle, `SELECT * FROM ${table}`);
    const { wholeTablePages, leavesATurn } = this.options.sizes ?? SIZES;
    if (pages > wholeTablePages) return this.clearLeaves(thread, handle, table, leavesATurn);
    await this.pause(0);
    if (db.open) rewriteTable(db, table);
  }

  /**
   * Clears the unused bytes of every page of a long table's rows
   * (`clearLeaf`), a few pages a turn. A write to the table meanwhile may
   * move rows between pages, so the pages are read again after one, until
   * each was cleared once or given up since: SQLite zeroes a page it frees.
   */
  private async clearLeaves(
    thread: Reader,
    handle: number,
    table: Table,
    leavesATurn: number,
  ): Promise<void> {
    const { db } = this.options;
    const pageSize = Number(db.pragma("page_size", { simple: true }));
    const cleared = new Set<number>();
    for (;;) {
      let written = outsideWordWrites(db);
      const leaves = (await leavesOf(thread, handle, table)).filter(
        (leaf) => !cleared.has(leaf.page),
      );
      if (leaves.length === 0) return;
      while (leaves.length > 0) {
        await this.pause(0);
        if (!db.open) return;
        if (outsideWordWrites(db) !== written) break;
        const turn = leaves.splice(0, leavesATurn);
        zeroed(
          db,
          db.transaction(() => {
            for (const leaf of turn) clearLeaf(db, table, pageSize, leaf);
          }),
        );
        for (const leaf of turn) cleared.add(leaf.page);
        written = outsideWordWrites(db);
      }
    }
  }

  /**
   * Writes zeroes over every free page, a few at a time. SQLite hands out
   * the page freed last first, so a table takes them all before any is given
   * back, or the same few would come round again. One an earlier end of the
   * app left half done is finished.
   */
  private async clearFreePages(): Promise<void> {
    const { db } = this.options;
    const free = () => Number(db.pragma("freelist_count", { simple: true }));
    const pageSize = Number(db.pragma("page_size", { simple: true }));
    const held = db
      // i18n-exempt: SQL, never shown to a person
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'freed_pages'")
      .get();
    if (free() === 0 && !held) return;
    // i18n-exempt: SQL, never shown to a person
    db.exec("CREATE TABLE IF NOT EXISTS freed_pages (zeroes BLOB NOT NULL)");
    // i18n-exempt: SQL, never shown to a person
    const take = db.prepare("INSERT INTO freed_pages (zeroes) VALUES (zeroblob(?))");
    for (let left = free(); left > 0; left = free()) {
      const pages = Math.min(left, PAGES_A_TURN);
      zeroed(db, () => take.run(pages * pageSize));
      await this.pause(TURN_GAP_MS);
      if (!db.open) return;
    }
    // i18n-exempt: SQL, never shown to a person
    const give = db.prepare(
      "DELETE FROM freed_pages WHERE rowid = (SELECT max(rowid) FROM freed_pages)",
    );
    while (zeroed(db, () => give.run()).changes > 0) {
      await this.pause(TURN_GAP_MS);
      if (!db.open) return;
    }
    // i18n-exempt: SQL, never shown to a person
    zeroed(db, () => db.exec("DROP TABLE freed_pages"));
  }

  private pause(ms: number): Promise<void> {
    return (
      this.options.pause?.(ms) ??
      new Promise((resolve) => {
        setTimeout(resolve, ms).unref?.();
      })
    );
  }
}
