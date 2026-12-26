import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { DecisionStore } from "../storage/decisionStore";
import { SettingsStore } from "../storage/settingsStore";
import { UsageStore } from "../storage/usageStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { FINISHED_WORK_SQL, PLACED_WORK_SQL, PlacedWorkScores } from "./placedWork";

it("reads each task's newest route once, however often the task was routed", () => {
  const db = freshDatabase();
  const tasks = new TaskService({ db });
  const decisions = new DecisionStore(db);
  const route = (taskId: string, model: string | null) =>
    decisions.recordRouting({
      taskId,
      provider: "anthropic-claude",
      model,
      bucket: "medium",
      served: "medium",
      rule: "R4",
      reasons: [],
    });
  for (const id of ["often", "once", "unrouted", "unplaced"])
    seedTask(tasks, { id, title: id, status: "running" });
  for (let at = 0; at < 40; at++) route("often", `model-${at}`);
  route("once", "model-once");
  // Its newest route placed it on no model, so its earlier one says nothing.
  route("unplaced", "model-before");
  route("unplaced", null);

  const { work } = new PlacedWorkScores(db, new SettingsStore(db)).data(Date.now());
  expect(work.map(({ id, model }) => [id, model]).sort()).toEqual([
    ["often", "model-39"],
    ["once", "model-once"],
  ]);

  // Finished work is priced by its newest route too.
  const at = Date.now();
  new UsageStore(db).record({
    taskId: "often",
    accountId: "account",
    model: { provider: "anthropic-claude", id: "model-39" },
    usage: { cost: 2, costSource: "listed-prices" },
    at,
  });
  tasks.close("often", { status: "done", reason: "finished", actor: "host" });
  const { samples } = new PlacedWorkScores(db, new SettingsStore(db)).data(Date.now());
  expect(samples).toEqual([
    { provider: "anthropic-claude", model: "model-39", level: "medium", cost: 2 },
  ]);

  // A subquery run again at every route costs the square of a task's routes.
  for (const sql of [PLACED_WORK_SQL, FINISHED_WORK_SQL]) {
    const values = sql === FINISHED_WORK_SQL ? [0, at] : [];
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as { detail: string }[];
    expect(plan.map(({ detail }) => detail).filter((d) => d.includes("CORRELATED"))).toEqual([]);
  }
});
