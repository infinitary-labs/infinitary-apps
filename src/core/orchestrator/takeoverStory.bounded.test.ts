/**
 * Who may take on a story another task published on an open pull request,
 * checked over every way one earlier task and its story can stand (the
 * goal: a task that continues another task's open pull request can publish
 * its saved story there; AGENTS.md "One owner": one writer per story). The
 * rule: a task takes on the story an earlier task wrote to request #N from
 * branch B only when that task handed its work to this one, is closed, is
 * in the same project, wrote to that very request from that branch outside
 * a fork review, and its last write there is settled. Through a chain, the
 * nearest task with a write to the request decides.
 *
 * Bound: one earlier task, every combination of its relation to the task
 * (4), its state (3), its project (2), where its story went (4) and its
 * last write (4), 384 cases; then every pair of a nearer and an older
 * earlier task, each one of four kinds, 16 cases. Records are real ones,
 * written through the task service over a fresh database.
 */
import type { ChangePresentationRecord, PresentationPublication } from "@shared/changePresentation";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { hash } from "./storyRetainedMedia";
import { takenOverStory } from "./takeoverStory";

const BRANCH = "inf/bring-back-allow-once-for-task-browser-calls-to-e2a4";
const NUMBER = 2381;
const PUBLISHED_HEAD = "48f636013bd91dc7f3e41b7c3fe93cfa2248f32d";
const STORY = [
  "<h3>Why</h3>",
  "A sign-in through an authenticator app asked for the same allowance on every call.",
  "<h3>What changed</h3>",
  "The task's browser asks Allow once for a sign-in's call to an authenticator app.",
].join("\n");

const RELATIONS = ["handed over", "handed onward", "related", "discovered from"] as const;
const STATES = ["open", "done", "dropped"] as const;
const PROJECTS = ["same", "other"] as const;
const WHERE = ["this request", "another request", "another branch", "a fork review"] as const;
const WRITES = ["confirmed", "sending", "uncertain", "reviewed edit"] as const;
type Relation = (typeof RELATIONS)[number];
type State = (typeof STATES)[number];
type Where = (typeof WHERE)[number];
type Write = (typeof WRITES)[number];

function sent(state: PresentationPublication["state"], revision: number, number: number) {
  return {
    revision,
    head: PUBLISHED_HEAD,
    state,
    region: STORY,
    regionHash: hash(STORY),
    title: "feat(browser): ask Allow once for a sign-in's call to an authenticator app",
    number,
    base: "main",
  } satisfies PresentationPublication;
}

function ledger(where: Where, write: Write): ChangePresentationRecord {
  const number = where === "another request" ? NUMBER - 1 : NUMBER;
  const story: ChangePresentationRecord =
    write === "reviewed edit"
      ? { revisions: [], receipts: [], reconciled: { number, region: STORY, story: true } }
      : {
          revisions: [],
          receipts: [],
          published: sent("confirmed", 7, number),
          // A replacement's write of revision 8 is still in flight or unknown.
          publication:
            write === "confirmed" ? sent("confirmed", 7, number) : sent(write, 8, number),
        };
  return {
    ...story,
    branch: where === "another branch" ? "inf/sort-the-now-panel-3c1d" : BRANCH,
    ...(where === "a fork review" ? { forkNumber: NUMBER } : {}),
  };
}

function world() {
  let clock = 1_000;
  const tasks = new TaskService({ db: freshDatabase(), strict: true, now: () => ++clock });
  let n = 0;
  const task = (repoId: string, state: State, story?: ChangePresentationRecord): TaskRecord => {
    const id = `t${++n}`;
    seedTask(tasks, { id, title: `Task ${id}`, repoId, branch: BRANCH, status: "idle" });
    if (story) seedDelivery(tasks, id, { presentations: [story] });
    if (state !== "open")
      tasks.close(id, {
        status: state,
        reason: state === "done" ? "superseded" : "cancelled",
        actor: "firstmate",
      });
    return tasks.get(id) as TaskRecord;
  };
  const relate = (earlier: TaskRecord, later: TaskRecord, relation: Relation) => {
    if (relation === "handed over") tasks.graph.link(earlier.id, later.id, "replaced-by", "host");
    if (relation === "handed onward") tasks.graph.link(later.id, earlier.id, "replaced-by", "host");
    if (relation === "related") tasks.graph.link(earlier.id, later.id, "related", "host");
    if (relation === "discovered from")
      tasks.graph.link(earlier.id, later.id, "discovered-from", "host");
  };
  return { tasks, task, relate };
}

const takes = (tasks: TaskService, id: string) =>
  takenOverStory(tasks, tasks.get(id) as TaskRecord, { branch: BRANCH, number: NUMBER });

describe("the story a task takes on from one earlier task", () => {
  const cases = RELATIONS.flatMap((relation) =>
    STATES.flatMap((state) =>
      PROJECTS.flatMap((project) =>
        WHERE.flatMap((where) =>
          WRITES.map((write) => ({ relation, state, project, where, write })),
        ),
      ),
    ),
  );

  it("checks every combination", () => {
    expect(cases.length).toBe(4 * 3 * 2 * 4 * 4);
  });

  it("takes it only where the rule holds, and then exactly that task's publication", () => {
    const { tasks, task, relate } = world();
    const misses: string[] = [];
    for (const shape of cases) {
      const story = ledger(shape.where, shape.write);
      const earlier = task(shape.project === "same" ? "apps" : "docs-site", shape.state, story);
      const later = task("apps", "open");
      relate(earlier, later, shape.relation);
      const holds =
        shape.relation === "handed over" &&
        shape.state !== "open" &&
        shape.project === "same" &&
        shape.where === "this request" &&
        (shape.write === "confirmed" || shape.write === "reviewed edit");
      const expected = holds
        ? {
            branch: BRANCH,
            revisions: [],
            receipts: [],
            ...(story.publication ? { publication: story.publication } : {}),
            ...(story.published ? { published: story.published } : {}),
            ...(story.reconciled ? { reconciled: story.reconciled } : {}),
          }
        : undefined;
      const got = takes(tasks, later.id);
      if (JSON.stringify(got) !== JSON.stringify(expected)) misses.push(JSON.stringify(shape));
    }
    expect(misses).toEqual([]);
  });
});

describe("the story a task takes on through a chain of two earlier tasks", () => {
  /** What an earlier task left on the request. */
  const KINDS = ["no story", "open with a story", "closed with a story", "closed mid-write"];
  const cases = KINDS.flatMap((nearer) => KINDS.map((older) => ({ nearer, older })));

  it("checks every pair", () => {
    expect(cases.length).toBe(16);
  });

  it.each(cases)("nearer: $nearer, older: $older", ({ nearer, older }) => {
    const { tasks, task, relate } = world();
    // Each task's story names its own revision, so the one taken shows whose it is.
    const story = (kind: string, revision: number): ChangePresentationRecord | undefined => {
      if (kind === "no story") return undefined;
      const published = sent("confirmed", revision, NUMBER);
      return {
        branch: BRANCH,
        revisions: [],
        receipts: [],
        published,
        publication:
          kind === "closed mid-write" ? sent("uncertain", revision + 1, NUMBER) : published,
      };
    };
    const make = (kind: string, revision: number) =>
      task("apps", kind.startsWith("open") ? "open" : "dropped", story(kind, revision));
    const first = make(older, 3);
    const second = make(nearer, 7);
    const later = task("apps", "open");
    relate(first, second, "handed over");
    relate(second, later, "handed over");
    // The nearest task with a story on the request decides, alone.
    const decides = nearer === "no story" ? older : nearer;
    const revision =
      decides === "closed with a story" ? (nearer === "no story" ? 3 : 7) : undefined;
    expect(takes(tasks, later.id)?.published?.revision).toBe(revision);
  });
});
