import { join } from "node:path";
import type { Card } from "@shared/cards";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { statementsDuring } from "../../../tests/helpers/statementRuns";
import { CardStore } from "./cardStore";
import { openDatabase } from "./db";

/**
 * Issue #3450 (cause 5): a supervision pass reads the kept put-off rows once,
 * and what it reads is always what the database holds.
 */
const TASKS = ["export", "billing", "search"];
const CARDS = ["c0", "c1", "c2", "c3", "c4"];
const card = (id: string, taskId: string, title: string, at: number): Card => ({
  id,
  taskId,
  author: "crewmate",
  priority: 25,
  title,
  meta: "crewmate",
  body: "<p>Ship the export rework now?</p>",
  actions: [{ id: "later", label: "Not until", variant: "secondary" }],
  status: "ready",
  createdAt: at,
});

it("reads put-off rows once until they change, through writes, rollbacks and other connections", () => {
  const dir = scratchDir("put-off-rows-");
  const db = openDatabase(dir);
  const other = new Database(join(dir, "firstmate.db"));
  const own = new CardStore(db);
  const elsewhere = new CardStore(other);
  const next = seededRandom(3450);
  let clock = 1_000;
  const store = () => (next() < 0.75 ? own : elsewhere);
  const keep = (to: CardStore) => {
    const id = pickFrom(next, CARDS);
    const task = pickFrom(next, TASKS);
    clock += 1_000;
    const at = clock;
    to.upsert(card(id, task, `Question ${at}`, at));
    to.resolve(id, "later");
    to.keepPutOff(id, { action: "later", until: { kind: "word" }, at, task });
  };
  const fresh = () =>
    (
      db
        .prepare(
          "SELECT id, title, put_off_json FROM cards WHERE put_off_json IS NOT NULL AND resolved_at IS NOT NULL ORDER BY created_at",
        )
        .all() as { id: string; title: string; put_off_json: string }[]
    ).map((row) => ({ id: row.id, title: row.title, task: JSON.parse(row.put_off_json).task }));
  const shown = (entries: ReturnType<CardStore["listPutOff"]>) =>
    entries.map(({ card, putOff }) => ({ id: card.id, title: card.title, task: putOff.task }));
  const matches = (step: string) => {
    const expected = fresh();
    expect(shown(own.listPutOff()), step).toEqual(expected);
    for (const task of TASKS)
      expect(shown(own.listPutOffOn(task)), `${step} ${task}`).toEqual(
        expected.filter((entry) => entry.task === task),
      );
  };
  const ops: Record<string, () => void> = {
    keep: () => keep(store()),
    clear: () => store().keepPutOff(pickFrom(next, CARDS), undefined),
    reopen: () => store().reopen(pickFrom(next, CARDS)),
    delete: () => store().deleteForTask(pickFrom(next, TASKS)),
    rollback: () => {
      expect(() =>
        db.transaction(() => {
          keep(own);
          matches("inside a transaction");
          throw new Error("roll back");
        })(),
      ).toThrow("roll back");
    },
  };
  const reached = new Set<string>();
  try {
    for (let step = 0; step < 120; step += 1) {
      const name = pickFrom(next, Object.keys(ops));
      ops[name]?.();
      reached.add(name);
      matches(`step ${step} (${name})`);
      const again = statementsDuring(db, () => {
        for (const task of TASKS) own.listPutOffOn(task);
        own.listPutOff();
      });
      expect(
        again.runs.filter((run) => run.source.includes("put_off_json IS NOT NULL")),
        `step ${step} (${name}) rereads`,
      ).toEqual([]);
    }
    expect([...reached].sort()).toEqual(Object.keys(ops).sort());
  } finally {
    other.close();
    db.close();
  }
});
