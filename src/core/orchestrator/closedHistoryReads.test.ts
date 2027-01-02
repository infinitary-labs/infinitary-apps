import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { statementsDuring } from "../../../tests/helpers/statementRuns";
import { KeptTaskRecords } from "../storage/keptTaskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { questionsNaming } from "./reviewCard";

/**
 * Issue #3450 (causes 3 and 4): the every-minute supervision pass must not
 * compose closed sibling parts or closed non-decision `related` tasks, while
 * keeping exact filter and order behavior.
 */

const opened: Database.Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

describe("supervision reads skip closed history (#3450)", () => {
  it("counts a parent's other building parts in SQL matching isDeliveryChild without composing closed siblings", () => {
    const db = freshDatabase();
    opened.push(db);
    let clock = Date.now() - 600_000;
    const now = () => (clock += 1_000);
    const tasks = new TaskService({ db, strict: true, now });

    seedTask(tasks, {
      id: "parent",
      title: "Ship export rework",
      status: "queued",
      startPolicy: "on-request",
    });
    seedTask(tasks, {
      id: "stopped",
      parentId: "parent",
      title: "Rework export retries",
      status: "queued",
      startPolicy: "on-request",
    });

    // Done building sibling and dropped building sibling.
    seedTask(tasks, {
      id: "done-part",
      parentId: "parent",
      title: "Split batches",
      status: "idle",
    });
    tasks.close("done-part", { status: "done", reason: "merged", actor: "host" });
    const doneClosedAt = tasks.get("done-part")?.closedAt;

    seedTask(tasks, {
      id: "dropped-part",
      parentId: "parent",
      title: "Old prototype",
      status: "idle",
    });
    tasks.close("dropped-part", { status: "dropped", reason: "cancelled", actor: "captain" });
    const droppedClosedAt = tasks.get("dropped-part")?.closedAt;

    // Case-sensitive match for startsWith("host:"): uppercase HOST: is not host-raised.
    seedTask(tasks, {
      id: "upper-source",
      parentId: "parent",
      title: "Check custom source",
      status: "idle",
      shape: { kind: "implement", kind_source: "HOST:custom" },
    });
    tasks.close("upper-source", { status: "done", reason: "merged", actor: "host" });
    const upperClosedAt = tasks.get("upper-source")?.closedAt;

    // Host-raised delivery child and non-work decision child close later and must be ignored.
    seedTask(tasks, {
      id: "host-review",
      parentId: "parent",
      title: "Review export retries",
      status: "idle",
      shape: { kind: "review", kind_source: "host:review" },
    });
    tasks.close("host-review", { status: "done", reason: "finished", actor: "host" });

    seedTask(tasks, {
      id: "child-decision",
      parentId: "parent",
      kind: "decision",
      title: "Approve rollout",
      status: "queued",
    });
    tasks.close("child-decision", { status: "done", reason: "finished", actor: "captain" });

    for (let i = 0; i < 30; i += 1) {
      const id = `old-part-${i}`;
      seedTask(tasks, { id, parentId: "parent", title: `Closed part ${i}`, status: "idle" });
      tasks.close(id, { status: "done", reason: "merged", actor: "host" });
    }
    const lastPartClosedAt = tasks.get("old-part-29")?.closedAt;
    expect(doneClosedAt).toBeDefined();
    expect(droppedClosedAt).toBeDefined();
    expect(upperClosedAt).toBeDefined();
    expect(lastPartClosedAt).toBeDefined();

    // Evict kept records so any record composition would hit task_records.
    KeptTaskRecords.of(db).forgetAll();
    const read = statementsDuring(db, () => tasks.graph.otherWorkParts("parent", "stopped"));
    expect(read.result).toEqual({
      total: 33,
      live: 0,
      dropped: 1,
      lastClosedAt: lastPartClosedAt,
    });
    const dataRuns = read.runs.filter((run) => !run.source.includes("sqlite_master"));
    expect(dataRuns).toHaveLength(1);
    expect(dataRuns[0]?.rows).toHaveLength(1);
    expect(read.runs.some((run) => run.source.includes("task_records"))).toBe(false);

    // A steady-state call runs only that single aggregate statement.
    KeptTaskRecords.of(db).forgetAll();
    const steady = statementsDuring(db, () => tasks.graph.otherWorkParts("parent", "stopped"));
    expect(steady.runs).toHaveLength(1);
    expect(steady.runs[0]?.rows).toHaveLength(1);

    // An open building sibling flips live to 1, while an open host-raised child does not.
    seedTask(tasks, {
      id: "open-host-review",
      parentId: "parent",
      title: "Open review",
      status: "queued",
      shape: { kind: "review", kind_source: "host:review" },
    });
    expect(tasks.graph.otherWorkParts("parent", "stopped").live).toBe(0);

    seedTask(tasks, {
      id: "open-part",
      parentId: "parent",
      title: "Remaining part",
      status: "queued",
    });
    expect(tasks.graph.otherWorkParts("parent", "stopped")).toMatchObject({ total: 34, live: 1 });
  });

  it("selects only related decisions in link order without composing closed non-decision work", () => {
    const db = freshDatabase();
    opened.push(db);
    let clock = Date.now() - 600_000;
    const now = () => (clock += 1_000);
    const tasks = new TaskService({ db, strict: true, now });

    seedTask(tasks, {
      id: "target",
      title: "Speed up export",
      status: "queued",
      startPolicy: "on-request",
    });
    for (let i = 0; i < 20; i += 1) {
      const id = `closed-rel-${i}`;
      seedTask(tasks, { id, title: `Related work ${i}`, status: "idle" });
      tasks.graph.link(id, "target", "related", "host");
      tasks.close(id, { status: "done", reason: "merged", actor: "host" });
    }

    // Create decision-b earlier than decision-a so link order differs from task creation order.
    seedTask(tasks, {
      id: "decision-b",
      kind: "decision",
      title: "Second question",
      status: "queued",
    });
    seedTask(tasks, {
      id: "decision-a",
      kind: "decision",
      title: "First question",
      status: "queued",
    });
    seedTask(tasks, {
      id: "decision-block",
      kind: "decision",
      title: "Blocking decision",
      status: "queued",
    });

    const tieTime = now();
    tasks.graph.insertLink("decision-a", "target", "related", "firstmate", tieTime);
    tasks.graph.insertLink("decision-b", "target", "related", "firstmate", tieTime);
    tasks.graph.insertLink("decision-block", "target", "blocks", "firstmate", tieTime);

    KeptTaskRecords.of(db).forgetAll();
    const measured = statementsDuring(db, () =>
      tasks.readProjection(() => ({
        first: questionsNaming("target", tasks).map((row) => row.id),
        second: questionsNaming("target", tasks).map((row) => row.id),
      })),
    );
    expect(measured.result).toEqual({
      first: ["decision-a", "decision-b"],
      second: ["decision-a", "decision-b"],
    });
    const decisionQueries = measured.runs.filter((run) =>
      run.source.includes("asking.kind = 'decision'"),
    );
    expect(decisionQueries).toHaveLength(1);
    const recordReads = measured.runs.filter((run) => run.source.includes("FROM task_records"));
    const composedIds = recordReads.flatMap((run) =>
      run.rows.map((row) => (row as { id?: string }).id),
    );
    expect(composedIds.sort()).toEqual(["decision-a", "decision-b"]);
  });
});
