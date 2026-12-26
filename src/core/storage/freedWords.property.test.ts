import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fenced, fencedAnswer, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { promisesRun } from "../../../tests/helpers/heldLogThread";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { PersonalStore } from "../personal/personalStore";
import { type AppDatabase, openDatabase } from "./db";
import { FreedWords } from "./freedWords";
import { InboxStore } from "./inboxStore";
import { foldLogOffThread } from "./logFold";
import { type ScrubRule, scrubText, scrubValue } from "./outsideDataScrub";
import { ScheduleStore } from "./scheduleStore";
import { SettingsStore } from "./settingsStore";

/**
 * INF-18776 asks that Google or X content past its days, or deleted by the
 * person, can no longer be read from the raw bytes of `firstmate.db` and its
 * log. Checked over seeded random orders of what the messages, rule runs and
 * panel values of a record go through, before a pass and while it runs:
 *
 * 1. Once a pass ends, no byte of the two files holds a word the record's
 *    rows no longer held when the pass began.
 * 2. Every row is the one a record no pass ever touched holds after the
 *    same changes.
 *
 * Each mail's words are one text of their own, said again all through it, so
 * a piece left anywhere still names it. The reading is of the files'
 * bytes, never through SQLite.
 *
 * Left out, since a pass does not reach it (docs/task-retention.md, "The
 * space deleted words leave"): another table taking a page that was freed
 * before the app zeroed what it frees, and before a first pass cleared it.
 */

const SEED = Number(process.env.FREED_WORDS_SEED ?? 18776);
/** Random records in each group; a group is one test, so a slow runner has time for each. */
const CASES = Number(process.env.FREED_WORDS_CASES ?? 8);
const GROUPS = [0, 1, 2, 3, 4, 5];
/**
 * A record whose panels' rows move between pages while those are cleared,
 * away from a page that still holds a deleted word: about one record in a
 * hundred does, and none of the groups'. Chosen by the check failing on it
 * without `clearLeaves` reading the pages again after a write.
 */
const ROWS_MOVE = 50_037;
/** Changes before a pass: a quiet day, or a busy one, which takes most free pages again. */
const CHANGES = [40, 100];

const NOW = 1_798_000_000_000;
const TABLES = { inbox: "id", schedule_runs: "id", plugin_kv: "extension_id, key" };
const RULES = ["mail-rule", "calendar-rule"];
const PANELS = ["inbox-glance", "week-plan"];
/** A panel keeps a value per conversation, each longer or shorter every time it is saved. */
const KEYS = Array.from({ length: 300 }, (_, n) => `thread-${n}`);
/** A subject line, a short mail, one that fills most of a page, and one over several. */
const LENGTHS = [40, 40, 300, 300, 900, 2_600, 9_000];

/** Every mail's words found whole in `text`, as `wordsOf` writes them. */
const wordsIn = (text: string) => new Set(text.match(/lease[0-9a-f]{9}/g) ?? []);

const rowsOf = (db: AppDatabase) =>
  Object.fromEntries(
    Object.entries(TABLES).map(([table, order]) => [
      table,
      db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all(),
    ]),
  );

/** One migrated record per page size, which each case copies: migrating takes half a second. */
const migrated = new Map<number, string>();

/** A folder holding a new record of this page size. */
function newRecord(pageSize: number): string {
  let from = migrated.get(pageSize);
  if (!from) {
    from = scratchDir("infinitary-freed-words-new-");
    const made = new Database(join(from, "firstmate.db"));
    made.pragma(`page_size = ${pageSize}`);
    made.exec("VACUUM");
    made.close();
    openDatabase(from).close();
    migrated.set(pageSize, from);
  }
  const dir = scratchDir("infinitary-freed-words-");
  copyFileSync(join(from, "firstmate.db"), join(dir, "firstmate.db"));
  return dir;
}

/** The stores over one record; the same changes go to the checked record and to the one no pass touches. */
function storesOf(db: AppDatabase) {
  const now = () => NOW;
  return {
    db,
    inbox: new InboxStore(db, { now }),
    schedules: new ScheduleStore(db),
    panels: new PersonalStore(db, now),
  };
}
type Stores = ReturnType<typeof storesOf>;

function world(next: () => number, untouched: Stores) {
  let checked: Stores | undefined;
  let clearPages = false;
  let mails = 0;
  const written: string[] = [];
  const both = (change: (stores: Stores) => void) => {
    change(untouched);
    if (checked) change(checked);
  };
  const hex = (length: number) =>
    Array.from({ length }, () => Math.floor(next() * 16).toString(16)).join("");
  /** A mail's words, about `length` characters of them. */
  const wordsOf = (length: number) => {
    const words = `lease${hex(9)}`;
    written.push(words);
    return `${words} `.repeat(Math.ceil(length / 15));
  };
  /** The words as an integration hands them on, fenced as Google's: an answer, or a line in a list. */
  const mail = (fence = fencedAnswer) =>
    fence(wordsOf(pickFrom(next, LENGTHS) * (0.5 + next())), {
      label: GOOGLE_DATA_FENCE,
      value: hex(16),
      at: NOW,
    });
  const ids = (sql: string) => untouched.db.prepare(sql).pluck().all() as number[];
  const some = (all: number[]) => all.filter(() => next() < 0.3);
  const advance = { nextFire: NOW, state: "enabled" as const };

  const refreshes = (keys: readonly string[], panel = pickFrom(next, PANELS)) => {
    for (const key of keys) {
      const words = wordsOf(pickFrom(next, [60, 800]) * (0.3 + 1.4 * next()));
      both(({ panels }) => panels.set(panel, key, words));
    }
  };

  const changes: Record<string, () => void> = {
    // A rule's event: its run and the message carrying it hold the same words.
    fires: () => {
      mails += 1;
      const words = mail(fenced);
      const scheduleId = pickFrom(next, RULES);
      const run = {
        scheduleId,
        revision: 1,
        plannedAt: NOW + mails,
        firedAt: NOW,
        catchUp: false,
        missed: 0,
        prompt: `Tell me what this mail asks.\n${words}`,
        events: [{ id: `mail-${mails}`, summary: words }],
      };
      both(({ schedules, inbox }) =>
        schedules.recordFire(run, advance, NOW, () =>
          inbox.enqueue("firstmate", run.prompt, undefined, "scheduled"),
        ),
      );
    },
    // More mail for a run still waiting: it and its message grow where they are, among full pages.
    gathers: () => {
      const waiting = untouched.schedules
        .waiting()
        .filter(({ inboxId }) => untouched.inbox.get(inboxId ?? 0)?.deliveredAt == null);
      if (waiting.length === 0) return;
      const run = pickFrom(next, waiting);
      mails += 1;
      const words = mail(fenced);
      const events = [...(run.events ?? []), { id: `mail-${mails}`, summary: words }];
      const prompt = `${run.prompt}\n${words}`;
      both(({ schedules, inbox }) =>
        schedules.foldFire(run.id, { ...run, prompt, events }, advance, () =>
          inbox.revise(run.inboxId ?? 0, prompt),
        ),
      );
    },
    message: () => {
      const words = next() < 0.5 ? mail() : "Did the release checks pass?";
      both(({ inbox }) => inbox.enqueue("firstmate", words, undefined, "agent"));
    },
    handed: () => {
      const waiting = some(ids("SELECT id FROM inbox WHERE delivered_at IS NULL"));
      both(({ inbox }) => inbox.markDelivered(waiting));
    },
    read: () => {
      const handed = some(ids("SELECT id FROM inbox WHERE delivered_at IS NOT NULL"));
      both(({ inbox }) => inbox.ack(handed));
    },
    settles: () => {
      const words = mail();
      for (const id of some(ids("SELECT id FROM schedule_runs WHERE delivery = 'waiting'")))
        both(({ schedules }) =>
          schedules.settle(id, {
            delivery: "handled",
            at: NOW,
            tasks: ["reply-to-harbour"],
            cards: [],
            found: `Answered it: ${words}`,
          }),
        );
    },
    removed: () => {
      const old = pickFrom(next, ids("SELECT DISTINCT revision FROM schedule_runs").concat(0));
      const id = pickFrom(next, RULES);
      if (next() < 0.15 && old) both(({ schedules }) => schedules.delete(id));
    },
    // A panel saves some of the threads it lists, each now longer or shorter.
    refreshes: () => refreshes(KEYS.filter(() => next() < 0.06)),
    drops: () => {
      const [panel, key] = [pickFrom(next, PANELS), pickFrom(next, KEYS)];
      if (next() < 0.1) both(({ panels }) => panels.clearExtension(panel));
      else both(({ panels }) => panels.delete(panel, key));
    },
    drafts: () => both(({ panels }) => panels.copySlice(PANELS[0] ?? "", "a-draft")),
    // Another table's rows take the pages these give back.
    settings: () => {
      if (!clearPages) return;
      const model = `model-${hex(200)}`;
      both(({ db }) =>
        db
          .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
          .run(`lab-${model}`, JSON.stringify(model.repeat(1 + Math.floor(next() * 8)))),
      );
    },
  };
  const often = ["fires", "fires", "message", "handed", "handed", "read", "read", "settles"];
  /**
   * Some records see mostly panels, whose lists are there from the start: where many rows that
   * share pages keep changing length, SQLite leaves the copies that zeroing misses.
   */
  const lists = next() < 0.5;
  const kinds = lists
    ? [...Array(8).fill("refreshes"), "drops", "settings"]
    : [...often, "gathers", "refreshes", "drops", "drafts", "removed", "settings"];

  /** The person's delete, as `SavedOutsideData` has the record's stores make it, or the words of some mails past their days. */
  const outsideWordsGo = (due: (words: string) => boolean) => {
    const rule: ScrubRule = {
      due: (label, _at, words) => label === GOOGLE_DATA_FENCE && due(words ?? ""),
      note: () => "[Google content deleted]",
    };
    both(({ schedules, inbox, panels }) => {
      schedules.rewriteRuns((text, at) => scrubText(text, rule, at));
      inbox.rewritePending((payload) => scrubValue(payload, rule, NOW));
      for (const panel of panels.slices())
        for (const { key, value } of panels.list(panel))
          if (due(JSON.stringify(value))) panels.delete(panel, key);
    });
  };
  return {
    written,
    /** What a day of this record begins with. */
    begin: () => {
      if (lists) for (const panel of PANELS) refreshes(KEYS, panel);
    },
    /** Every message read, rule deleted and panel removed, which leaves the most free pages. */
    allGoes: () => {
      const messages = ids("SELECT id FROM inbox");
      both(({ inbox, schedules, panels }) => {
        inbox.ack(messages);
        for (const id of RULES) schedules.delete(id);
        for (const panel of panels.slices()) panels.clearExtension(panel);
      });
    },
    change: () => changes[pickFrom(next, kinds)]?.(),
    outsideWordsGo,
    check: (stores: Stores) => {
      checked = stores;
    },
    /** From here on, every page the record has free is one the app cleared. */
    pagesAreClear: () => {
      clearPages = true;
    },
  };
}

async function play(seed: number): Promise<{ gone: number }> {
  const next = seededRandom(seed);
  const pageSize = pickFrom(next, [1_024, 4_096, 8_192]);
  /** Whether the record was written before the app zeroed what it frees. */
  const older = next() < 0.5;
  /** Whether every table counts as a long one, cleared page by page. */
  const long = !older && next() < 0.5;
  const label = `seed ${seed}, ${pageSize}-byte pages, ${older ? "written before zeroing" : "new"}${long ? ", long tables" : ""}`;
  const dir = newRecord(pageSize);
  const path = join(dir, "firstmate.db");
  const untouched = storesOf(new Database(join(newRecord(pageSize), "firstmate.db")));
  const { written, begin, change, allGoes, outsideWordsGo, check, pagesAreClear } = world(
    next,
    untouched,
  );
  if (older) {
    const before = new Database(path);
    before.pragma("journal_mode = WAL");
    check(storesOf(before));
    for (let n = 0; n < 100; n++) change();
    if (next() < 0.5) allGoes();
    before.close();
  }
  const db = openDatabase(dir);
  check(storesOf(db));
  let look = () => {};
  const stop = foldLogOffThread(db, {
    repeat: (_every, run) => {
      look = run;
      return () => {};
    },
  });
  const settings = new SettingsStore(db);
  let clock = NOW;
  const failures: string[] = [];
  const freed = new FreedWords({
    db,
    state: {
      get: () => settings.getFreedWords(),
      set: (state) => settings.setFreedWords(state),
    },
    holds: () => true,
    now: () => clock,
    log: (line) => failures.push(line),
    ...(long ? { sizes: { wholeTablePages: 0, leavesATurn: 10 } } : {}),
    pause: async () => {
      // The record is written to between any two turns of a pass.
      if (next() < 0.5) change();
      await promisesRun();
    },
  });
  /** Runs a pass to its end, the log's folding looking on; answers the words gone by its start. */
  const pass = async (): Promise<string[]> => {
    const held = wordsIn(JSON.stringify(rowsOf(untouched.db)));
    const gone = written.filter((words) => !held.has(words));
    let ended = false;
    void freed.clear().then(() => {
      ended = true;
    });
    await vi.waitFor(() => {
      look();
      expect(ended, `the pass ends, ${label}`).toBe(true);
    }, 20_000);
    return gone;
  };

  if (next() < 0.5) {
    await pass();
    pagesAreClear();
  } else if (!older) pagesAreClear();
  begin();
  for (let n = pickFrom(next, CHANGES); n > 0; n--) change();
  // The person's delete, some words past their days, or a day none are due.
  const share = pickFrom(next, [1, 0.2, 0]);
  const due = new Set(written.filter(() => next() < share));
  outsideWordsGo((text) => [...wordsIn(text)].some((words) => due.has(words)));
  clock += 60_000;
  const gone = await pass();

  expect(failures, label).toEqual([]);
  expect(settings.getFreedWords()?.clearedAt, label).toBe(clock);
  expect(rowsOf(db), `rule 2, ${label}`).toEqual(rowsOf(untouched.db));
  expect(db.pragma("integrity_check", { simple: true }), label).toBe("ok");
  await stop();
  // Read last: closing a file SQLite has open drops this process's locks on it.
  const readable = new Set(
    [path, `${path}-wal`]
      .filter((file) => existsSync(file))
      .flatMap((file) => [...wordsIn(readFileSync(file, "latin1"))]),
  );
  const left = gone.filter((words) => readable.has(words));
  expect(left, `rule 1, ${label}`).toEqual([]);
  db.close();
  untouched.db.close();
  return { gone: gone.length };
}

describe("the bytes a deleted word leaves", () => {
  it.each(GROUPS)(
    `no deleted word is left in the record's files, and every row is as it was (group %i of ${CASES})`,
    async (group) => {
      let gone = 0;
      for (let n = 0; n < CASES; n++) gone += (await play(SEED + group * CASES + n)).gone;
      // Changes that stopped deleting words would leave nothing to look for.
      expect(gone).toBeGreaterThan(CASES * 40);
    },
    60_000,
  );

  it("no deleted word is left when rows move between a long table's pages while they are cleared", async () => {
    expect((await play(ROWS_MOVE)).gone).toBeGreaterThan(40);
  });
});
