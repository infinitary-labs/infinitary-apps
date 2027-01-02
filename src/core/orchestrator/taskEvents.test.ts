/**
 * "A task it waits on opens a pull request" (`tasks/wait_pr_opened`), asked
 * for so a task that only needs another's code can start on its branch the
 * moment that branch has a pull request, without polling. It fires at once, as "A task closes"
 * does, when a task records `pr_opened` and another open task waits on it
 * through a blocks link; its optional filter names the waiting task, and
 * its item names the waiting task, the task it waits on and the pull
 * request. Each case drives a real Scheduler over a migrated store and the
 * real task record, whose one writer records the pull request as the
 * change checks do and writes whom it concerns.
 */

import { describe, expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { ScheduleStore } from "../storage/scheduleStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { Scheduler } from "./scheduler";
import {
  lookOnPullRequest,
  TASK_EVENTS_ID,
  WAIT_PR_OPENED_EVENT,
  withTaskEvents,
} from "./taskEvents";
import type { TypedWake } from "./wakes";

const PROMPT = "Start the waiting task on the branch it waits on: {{events}}";

function setup() {
  const db = openInMemoryDatabase();
  const tasks = new TaskService({ db, strict: true });
  const prompts: string[] = [];
  const scheduler = new Scheduler({
    store: new ScheduleStore(db),
    notify: (wake: TypedWake) => {
      if (wake.facts.kind === "scheduled") prompts.push(wake.facts.prompt);
      return null;
    },
    broadcastEvent: () => {},
    // The clock never moves, so no tick's cadence ever comes round: only a look at once runs.
    now: () => Date.UTC(2027, 0, 2, 10, 0),
    events: withTaskEvents(tasks),
  });
  lookOnPullRequest(tasks, scheduler);
  const parser = seedTask(tasks, { id: "parser", title: "Split the parser", status: "running" });
  /** The rule as Settings or `schedule_prompt` saves it, once it found its place. */
  const listen = async (filter?: Record<string, string>) => {
    const rule = scheduler.create(
      {
        kind: "event",
        integration: TASK_EVENTS_ID,
        event: WAIT_PR_OPENED_EVENT,
        ...(filter ? { filter } : {}),
      },
      PROMPT,
      true,
      "Stack on a pushed branch",
    );
    await scheduler.settled();
    return rule;
  };
  /** A pull request opened, recorded as the change checks record one (`noteChange`). */
  const open = async (taskId: string, number: number) => {
    const url = `https://github.com/octo/meter/pull/${number}`;
    tasks.delivery.recordChangeEvidence(
      taskId,
      {
        changeLabel: `#${number}`,
        prUrl: url,
        prNumber: number,
        prBase: "main",
        headSha: "4f1c2e9",
      },
      { kind: "pr_opened", text: `PR #${number} ${url}`, feed: true },
    );
    await scheduler.settled();
  };
  const runs = (id: string) => scheduler.history(id);
  return { tasks, scheduler, prompts, parser, listen, open, runs };
}

describe("a task it waits on opens a pull request (tasks/wait_pr_opened)", () => {
  it("runs at once, naming the waiting task, the task it waits on and the pull request", async () => {
    const h = setup();
    const meter = seedTask(h.tasks, {
      id: "meter",
      title: "Build the meter on the parser",
      status: "queued",
      blockedBy: [h.parser.id],
    });
    const rule = await h.listen();
    expect(h.prompts).toEqual([]);

    await h.open(h.parser.id, 14899);
    expect(h.runs(rule.id)).toHaveLength(1);
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain(
      `${meter.key} Build the meter on the parser waits on ${h.parser.key} Split the parser, which opened pull request #14899 https://github.com/octo/meter/pull/14899`,
    );

    // A later look finds nothing new, so the same opening never runs it twice.
    h.scheduler.lookNow(TASK_EVENTS_ID);
    await h.scheduler.settled();
    expect(h.runs(rule.id)).toHaveLength(1);
  });

  it("names the branch a batched project's change is, when it has no pull request of its own", async () => {
    const h = setup();
    const meter = seedTask(h.tasks, {
      id: "meter",
      title: "Build the meter on the parser",
      status: "queued",
      blockedBy: [h.parser.id],
    });
    await h.listen();
    h.tasks.delivery.recordChangeEvidence(
      h.parser.id,
      { changeLabel: "inf/split-parser", headSha: "4f1c2e9" },
      { kind: "pr_opened", text: "Pushed the branch inf/split-parser to octo/meter", feed: true },
    );
    await h.scheduler.settled();
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain(
      `${meter.key} Build the meter on the parser waits on ${h.parser.key} Split the parser, which pushed the branch inf/split-parser`,
    );
  });

  it("with a waiting task named, tells only what that task waits on", async () => {
    const h = setup();
    const meter = seedTask(h.tasks, {
      id: "meter",
      title: "Build the meter on the parser",
      status: "queued",
      blockedBy: [h.parser.id],
    });
    const docs = seedTask(h.tasks, {
      id: "docs",
      title: "Document the parser's grammar",
      status: "queued",
      blockedBy: [h.parser.id],
    });
    const rule = await h.listen({ task: docs.key });
    await h.open(h.parser.id, 14900);
    expect(h.runs(rule.id)).toHaveLength(1);
    expect(h.prompts[0]).toContain(`${docs.key} Document the parser's grammar waits on`);
    expect(h.prompts[0]).not.toContain(meter.key);
  });

  it("stays quiet for a task nobody waits on, a closed waiter and an opening before its first look", async () => {
    const h = setup();
    const before = seedTask(h.tasks, {
      id: "lexer",
      title: "Split the lexer",
      status: "running",
    });
    seedTask(h.tasks, {
      id: "tokens",
      title: "Name the lexer's tokens",
      status: "queued",
      blockedBy: [before.id],
    });
    // Opened while nothing listened: the rule's first look only finds its place.
    await h.open(before.id, 14901);
    const rule = await h.listen();

    const alone = seedTask(h.tasks, { id: "alone", title: "Tidy the readme", status: "running" });
    await h.open(alone.id, 14902);
    const waiter = seedTask(h.tasks, {
      id: "meter",
      title: "Build the meter on the parser",
      status: "queued",
      blockedBy: [h.parser.id],
    });
    h.tasks.close(waiter.id, { status: "dropped", reason: "cancelled", actor: "captain" });
    await h.open(h.parser.id, 14903);

    expect(h.runs(rule.id)).toEqual([]);
    expect(h.prompts).toEqual([]);
  });

  it("refuses a waiting task the record does not hold when the rule is saved, and takes an empty one", async () => {
    const h = setup();
    expect(() =>
      h.scheduler.create(
        {
          kind: "event",
          integration: TASK_EVENTS_ID,
          event: WAIT_PR_OPENED_EVENT,
          filter: { task: "NOPE-1" },
        },
        PROMPT,
        true,
      ),
    ).toThrow('No task is named "NOPE-1". Name the task by its key.');
    expect((await h.listen({ task: "" })).state).toBe("enabled");
  });
});
