import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import {
  GITHUB_LIMIT_KINDS,
  type GithubLimitKind,
  githubLimitAnswer,
  NAMED_SECONDS,
  SECONDARY_BODY,
} from "../../../tests/helpers/githubRateLimitAnswers";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import {
  CREATED,
  OWNER,
  PROJECT,
  type WatchedJob,
  type WatchedRunFixture,
  watchedGitHub,
  watchedRun,
} from "../../../tests/helpers/watchedGitHub";
import { InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { createChangeDelivery } from "./changeDelivery";
import { ChangePresentations } from "./changePresentations";
import { CHECK_WATCH_BOUND_MS, CheckWatcher } from "./checkWatch";
import { RUN_WATCH_BOUND_MS, RunWatcher } from "./runWatch";
import type { TypedWake } from "./wakes";
import { WatchRound } from "./watchRound";
import { WorkflowEvidenceService } from "./workflowEvidence";

/**
 * INF-18500's approved plan, part 1: the minute's watches ask GitHub about
 * every run and pushed version together. Two rules, from the plan's words:
 *
 * 1. Whatever a watched run goes through, and whether GitHub answers the
 *    batched request, refuses it or leaves the run out, its crewmates get the
 *    wakes they always did: the first failure once, then the end once.
 * 2. After a rate limit refusal of any of the round's reads, none of them
 *    goes to GitHub before the time it named, or a minute on when it named
 *    none; then every watch is read and no wake is lost.
 *
 * Bounded checks on the real watchers, round, check reader and GitHub client.
 * The first: every sequence of up to three minutes, each one of six run
 * states and three answers, for a pushed branch and for a pull request; and
 * by itself a run that is gone, a new push, and each watch's time-out. The
 * second: every kind of refusal at each read.
 */

const MINUTE = 60_000;
const START = Date.parse("2026-12-25T21:20:00Z");
const ID = "infinitary-meter";
const FIRST_RUN = 51_849_000_000;
const FIRST_JOB = 160_298_000_000;
const FIRST_PULL = 2_101;
/** The project the fork `OWNER` holds was made from. */
const UPSTREAM = "acme-upstream";
const REST_CHECKS = "/check-runs";

const JOB_START = CREATED;
const JOB_END = "2026-12-25T21:19:22Z";

const unitTests = (id: number, over: Partial<WatchedJob> = {}): WatchedJob => ({
  id,
  name: "unit-tests",
  status: "in_progress",
  conclusion: null,
  started: JOB_START,
  completed: null,
  ...over,
});
const ended = (conclusion: string, failedStep?: string): Partial<WatchedJob> => ({
  status: "completed",
  conclusion,
  completed: JOB_END,
  ...(failedStep ? { failedStep } : {}),
});

/**
 * One task per run, each with a run watch on it and a check watch on its
 * version: a pushed branch's, or with `pulls` its own pull request's. With
 * `upstream` the last task publishes to the project the fork was made from.
 */
function world(
  count: number,
  options: { runsATask?: number; since?: number; pulls?: true; upstream?: true } = {},
) {
  const perTask = options.runsATask ?? 1;
  const since = options.since ?? START - 5 * MINUTE;
  const db = freshDatabase();
  let now = START;
  const home = scratchDir("infinitary-watch-round-");
  const repos = new RepoRegistry(db, join(home, "fleet"), {});
  const tasks = new TaskService({ db, repos, strict: true, now: () => now });
  const dir = join(home, PROJECT);
  mkdirSync(dir, { recursive: true });
  seedProject(db, {
    id: ID,
    name: PROJECT,
    path: dir,
    origin: `https://github.com/${OWNER}/${PROJECT}.git`,
    delivery: "queue-pr",
  });
  const runs: WatchedRunFixture[] = [];
  const taskIds: string[] = [];
  for (let n = 0; n < count; n++) {
    const id = `w${`${n}`.padStart(7, "0")}`;
    const branch = `inf/watched-${n}`;
    const head = `${n + 1}`.padStart(40, "c");
    taskIds.push(id);
    seedTask(tasks, {
      id,
      title: `Watch run ${n}`,
      status: "idle",
      repoId: ID,
      branch,
      worktreeDir: dir,
    });
    tasks.turns.markIdle(id, { at: since });
    const own = Array.from({ length: perTask }, (_, at) =>
      watchedRun(FIRST_RUN + n * perTask + at, {
        head,
        branch,
        workflow: 1 + at,
        ...(options.pulls ? { pull: FIRST_PULL + n, event: "pull_request" } : {}),
        jobs: [unitTests(FIRST_JOB + n * perTask + at)],
      }),
    );
    runs.push(...own);
    seedDelivery(tasks, id, {
      headSha: head,
      ...(options.pulls
        ? {
            prNumber: FIRST_PULL + n,
            prUrl: `https://github.com/${OWNER}/${PROJECT}/pull/${FIRST_PULL + n}`,
          }
        : {
            changeLabel: branch,
            prUrl: `https://github.com/${OWNER}/${PROJECT}/compare/${branch}`,
          }),
      ...(options.upstream && n === count - 1
        ? { publicationOrigin: `https://github.com/${UPSTREAM}/${PROJECT}.git` }
        : {}),
      ci: "pending",
      ciAt: since,
      ciWatch: { head, since, nextAt: START, tries: 0 },
      runWatches: own.map((run) => ({
        runId: run.id,
        name: "ci",
        attempt: 1,
        since,
        nextAt: START,
        failureSeen: false,
      })),
    });
  }
  const github = watchedGitHub(() => runs);
  const upstream = watchedGitHub(() => runs, UPSTREAM);
  const forgeFor = (repo?: { origin?: string | null }) =>
    repo?.origin?.includes(UPSTREAM) ? upstream.forge : github.forge;
  const delivery = createChangeDelivery({
    tasks,
    repos,
    forgeFor,
    presentations: new ChangePresentations({
      tasks,
      mediaDir: () => join(home, "media"),
      head: async () => "",
    }),
    validateRange: async () => {},
    now: () => now,
    proofDir: (taskId) => join(home, "proof", taskId),
  });
  const evidence = new WorkflowEvidenceService({ tasks, repos, forgeFor, now: () => now });
  const round = new WatchRound({
    runPlace: (taskId) => evidence.runPlace(taskId),
    changePlace: (taskId) => delivery.checks.changePlace(taskId),
    readRun: (taskId, runId) => evidence.readWatched(taskId, runId),
  });
  const inbox = new InboxStore(db, { now: () => now });
  const wakes = new Map<string, TypedWake["facts"][]>();
  const steer = async (taskId: string, wake: TypedWake) => {
    wakes.set(taskId, [...(wakes.get(taskId) ?? []), wake.facts]);
    if (wake.once) inbox.enqueueSteerOnce(taskId, { ...wake, once: wake.once });
  };
  const runWatcher = new RunWatcher({
    tasks,
    inbox,
    steer,
    read: (taskId, runId) => evidence.readWatched(taskId, runId),
    othersRunning: (taskId, own, at) => delivery.checks.othersRunning(taskId, own, at),
    ask: (due, at) => round.askRuns(due, at),
    held: (taskId, at) => round.runsHeld(taskId, at),
  });
  const checkWatcher = new CheckWatcher({
    tasks,
    inbox,
    steer,
    read: (taskId, afterTurn, asked) =>
      delivery.checks.readWatched(taskId, afterTurn, round, asked),
    othersRunning: (taskId, own, at) => delivery.checks.othersRunning(taskId, own, at),
    ask: (due) => round.askVersions(due),
    held: (taskId, at) => round.changeHeld(taskId, at),
  });
  return {
    ...github,
    upstream,
    runs,
    taskIds,
    tasks,
    /** The wakes a task got of one kind, in order. */
    woken: (taskId: string, kind: "run-watch" | "checks-settled") =>
      (wakes.get(taskId) ?? []).filter((facts) => facts?.kind === kind),
    /** One pass `minute` minutes in, and the requests it made. */
    tick: async (minute: number) => {
      now = START + minute * MINUTE;
      vi.setSystemTime(now);
      const from = github.requests.length;
      await Promise.all([checkWatcher.poll(now), runWatcher.poll(now)]);
      return github.requests.slice(from);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type State = "queued" | "running" | "failing" | "passed" | "failed" | "cancelled";
const GOING: readonly State[] = ["queued", "running", "failing"];
const ENDED: readonly State[] = ["passed", "failed", "cancelled"];
const STEP = "Run the unit tests";

/** Moves a run to `state`; one that goes on after a failure is GitHub's next attempt of it. */
function move(run: WatchedRunFixture, state: State, minute: number) {
  const [job] = run.jobs as [WatchedJob];
  if (job.conclusion === "failure" && (state === "queued" || state === "running")) {
    run.attempt += 1;
    run.started = new Date(START + minute * MINUTE).toISOString();
  }
  run.updated = new Date(START + minute * MINUTE).toISOString();
  run.status = state === "queued" ? "queued" : ENDED.includes(state) ? "completed" : "in_progress";
  run.conclusion =
    state === "passed"
      ? "success"
      : state === "failed"
        ? "failure"
        : state === "cancelled"
          ? "cancelled"
          : null;
  const was: Record<State, Partial<WatchedJob>> = {
    queued: { status: "queued" },
    running: { status: "in_progress" },
    failing: ended("failure", STEP),
    passed: ended("success"),
    failed: ended("failure", STEP),
    cancelled: ended("cancelled"),
  };
  run.jobs = [unitTests(FIRST_JOB + run.id - FIRST_RUN + run.attempt * 1_000_000, was[state])];
}

/** Every sequence of 1 to `bound` steps where only the last may end the run. */
function sequences<S>(going: readonly S[], last: readonly S[], bound: number): S[][] {
  const all: S[][] = [];
  let level: S[][] = [[]];
  for (let length = 1; length <= bound; length++) {
    all.push(...level.flatMap((before) => [...going, ...last].map((step) => [...before, step])));
    level = level.flatMap((before) => going.map((step) => [...before, step]));
  }
  return all;
}

/** The wakes the plan promises, worked out from the states alone; a run still going then passes. */
function expected(states: readonly State[]) {
  const last = states.at(-1) as State;
  const failure = states.some((state) => state === "failing");
  const end = ENDED.includes(last) ? last : "passed";
  const broken = [expect.objectContaining({ name: "unit-tests", failedAt: STEP })];
  const check = { passed: "success", failed: "failure", cancelled: "cancelled" }[
    end as "passed" | "failed" | "cancelled"
  ];
  return {
    run: [
      ...(failure ? [{ outcome: "first-failure", jobs: broken }] : []),
      { outcome: end, jobs: end === "failed" ? broken : [] },
    ],
    checks: [
      ...(failure
        ? [{ outcome: "first-failure", checks: [{ name: "unit-tests", state: "failure" }] }]
        : []),
      { outcome: "finished", checks: [{ name: "unit-tests", state: check }] },
    ],
  };
}

describe("the minute's reads asked together (INF-18500)", () => {
  it("asks once for 48 watched runs and 10 versions, and a quiet minute costs no more than 5 counted REST calls", async () => {
    const w = world(10, { runsATask: 5 });
    w.runs.splice(48);
    // The last task watches two runs another task watches too.
    const shared = w.taskIds[9] as string;
    const watches = w.tasks.get(shared)?.delivery?.runWatches ?? [];
    seedDelivery(w.tasks, shared, {
      runWatches: watches.map((watch, at) => ({
        ...watch,
        runId: (w.runs[at < 3 ? 45 + at : at] as WatchedRunFixture).id,
      })),
    });
    await w.tick(0);
    // The check watch reads every minute for its first ten reads.
    for (let minute = 1; minute <= 9; minute++) {
      // A run that goes on moves its own times every minute.
      for (const run of w.runs) run.updated = new Date(START + minute * MINUTE).toISOString();
      const made = await w.tick(minute);
      const batched = made.filter((request) => request.path === "/graphql");
      expect(batched).toHaveLength(2);
      const asked = batched.flatMap((request) =>
        [...request.body.matchAll(/runs\/(\d+)/g)].map(([, id]) => Number(id)),
      );
      expect(asked.sort()).toEqual(w.runs.map((run) => run.id).sort());
      expect(made.filter((request) => request.counted).length).toBeLessThanOrEqual(5);
    }
    expect(w.taskIds.flatMap((id) => w.woken(id, "run-watch"))).toEqual([]);
    expect(w.taskIds.flatMap((id) => w.woken(id, "checks-settled"))).toEqual([]);
  });

  type Step = { state: State; leftOut: boolean };
  const steps = (states: readonly State[]): Step[] =>
    states.flatMap((state) => [false, true].map((leftOut) => ({ state, leftOut })));
  // Split by the first minute to keep each test inside the in-memory budget.
  it.each([...steps(GOING), ...steps(ENDED)].map((first) => [first.state, first.leftOut] as const))(
    "wakes for every run as before, in every case up to three minutes starting %s (left out: %s), each later item answered or left out",
    async (state, leftOut) => {
      const cases = sequences(steps(GOING), steps(ENDED), 3).filter(
        ([first]) => first?.state === state && first.leftOut === leftOut,
      );
      expect(cases).toHaveLength(ENDED.includes(state) ? 1 : 1 + 12 + 6 * 12);
      const w = world(cases.length);
      for (let minute = 0; minute <= 3; minute++) {
        for (const [at, run] of w.runs.entries()) {
          const now = cases[at]?.[minute];
          if (!now && ENDED.includes(cases[at]?.at(-1)?.state as State)) continue;
          move(run, now?.state ?? "passed", minute);
          if (now?.leftOut) run.leftOut = true;
          else delete run.leftOut;
        }
        await w.tick(minute);
      }
      for (const [at, taskId] of w.taskIds.entries()) {
        const states = (cases[at] ?? []).map((now) => now.state);
        const { run, checks } = expected(states);
        const name = cases[at]
          ?.map((now) => `${now.state}${now.leftOut ? " left out" : ""}`)
          .join();
        expect(w.woken(taskId, "run-watch"), name).toMatchObject(run);
        expect(w.woken(taskId, "run-watch"), name).toHaveLength(run.length);
        expect(w.woken(taskId, "checks-settled"), name).toMatchObject(checks);
        expect(w.woken(taskId, "checks-settled"), name).toHaveLength(checks.length);
      }
    },
  );

  it("wakes for every run of a pull request as before, in every case up to three minutes", async () => {
    const cases = sequences(GOING, ENDED, 3);
    const w = world(cases.length, { pulls: true });
    for (let minute = 0; minute <= 3; minute++) {
      for (const [at, run] of w.runs.entries()) {
        const state = cases[at]?.[minute];
        if (state || !ENDED.includes(cases[at]?.at(-1) as State))
          move(run, state ?? "passed", minute);
      }
      await w.tick(minute);
    }
    for (const [at, taskId] of w.taskIds.entries()) {
      const { run, checks } = expected(cases[at] ?? []);
      const name = cases[at]?.join();
      expect(w.woken(taskId, "run-watch"), name).toMatchObject(run);
      expect(w.woken(taskId, "run-watch"), name).toHaveLength(run.length);
      expect(w.woken(taskId, "checks-settled"), name).toMatchObject(checks);
      expect(w.woken(taskId, "checks-settled"), name).toHaveLength(checks.length);
    }
  });

  it("reads a pull request's running checks from the batched answer alone", async () => {
    const w = world(3, { pulls: true });
    for (const minute of [0, 1]) {
      const made = await w.tick(minute);
      expect(made.filter((request) => request.path.includes(REST_CHECKS))).toEqual([]);
    }
    for (const id of w.taskIds) expect(w.tasks.get(id)?.delivery?.ciWatch?.tries).toBe(2);
  });

  it("asks each run and version in the repository its task publishes to", async () => {
    const w = world(2, { upstream: true });
    const [fork, upstream] = w.runs as [WatchedRunFixture, WatchedRunFixture];
    await w.tick(0);
    const versions = (at: { requests: { path: string; body: string }[] }) =>
      at.requests.flatMap((request) =>
        [...request.body.matchAll(/object\(oid: \\"([0-9a-f]+)/g)].map(([, sha]) => sha),
      );
    expect(versions(w)).toEqual([fork.head]);
    expect(versions(w.upstream)).toEqual([upstream.head]);
    const runs = (at: { requests: { path: string; body: string }[] }) =>
      at.requests.flatMap((request) =>
        [...request.body.matchAll(/runs\/(\d+)/g)].map(([, id]) => Number(id)),
      );
    expect(runs(w)).toEqual([fork.id]);
    expect(runs(w.upstream)).toEqual([upstream.id]);
  });

  // A contribution's run may live in its fork (docs/forge.md, "Workflow logs and artifacts"); the plan keeps every wake.
  it("wakes for a run the contribution's fork hosts, apart from a task with no fork to read it in", async () => {
    const w = world(2, { upstream: true });
    const [contributor, forkless] = w.taskIds as [string, string];
    const [run] = w.runs as [WatchedRunFixture];
    const origin = (owner: string) => `https://github.com/${owner}/${PROJECT}.git`;
    seedDelivery(w.tasks, contributor, {
      publicationOrigin: origin(UPSTREAM),
      contribution: {
        upstream: { id: 101, fullName: `${UPSTREAM}/${PROJECT}`, origin: origin(UPSTREAM) },
        fork: { id: 102, fullName: `${OWNER}/${PROJECT}`, origin: origin(OWNER) },
        destination: "upstream",
      },
    });
    const watches = w.tasks.get(contributor)?.delivery?.runWatches ?? [];
    seedDelivery(w.tasks, forkless, { runWatches: watches });
    run.leftOut = true;
    w.upstream.control.refuse = (_method, path) =>
      path.includes("/actions/runs/")
        ? Response.json({ message: "Not Found" }, { status: 404 })
        : undefined;
    await w.tick(0);
    expect(w.woken(contributor, "run-watch")).toEqual([]);
    expect(w.woken(forkless, "run-watch")).toMatchObject([{ outcome: "gone" }]);
    move(run, "passed", 1);
    await w.tick(1);
    expect(w.woken(contributor, "run-watch")).toMatchObject([{ outcome: "passed" }]);
  });

  it("says once that a run is gone, and that a branch is once two reads found none", async () => {
    const w = world(2);
    await w.tick(0);
    w.runs.shift();
    await w.tick(1);
    const [gone, other] = w.taskIds as [string, string];
    expect(w.woken(gone, "run-watch")).toMatchObject([{ outcome: "gone" }]);
    expect(w.woken(gone, "checks-settled")).toEqual([]);
    await w.tick(2);
    await w.tick(3);
    expect(w.woken(gone, "run-watch")).toHaveLength(1);
    expect(w.woken(gone, "checks-settled")).toMatchObject([{ outcome: "gone" }]);
    expect(w.woken(other, "run-watch")).toEqual([]);
    expect(w.woken(other, "checks-settled")).toEqual([]);
  });

  it("wakes about a new push's checks on the minute that finds it, not the watched version's", async () => {
    const w = world(1);
    await w.tick(0);
    const [was] = w.runs as [WatchedRunFixture];
    const pushed = watchedRun(FIRST_RUN + 9, {
      head: "2".padStart(40, "d"),
      branch: was.branch,
      jobs: [unitTests(FIRST_JOB + 9)],
    });
    move(pushed, "passed", 1);
    w.runs.push(pushed);
    await w.tick(1);
    const [taskId] = w.taskIds as [string];
    expect(w.woken(taskId, "checks-settled")).toMatchObject([
      {
        outcome: "finished",
        head: pushed.head,
        checks: [{ name: "unit-tests", state: "success" }],
      },
    ]);
    expect(w.woken(taskId, "run-watch")).toEqual([]);
  });

  it("ends a run watch at its bound with the failed step the run's own read names", async () => {
    const w = world(1, { since: START - RUN_WATCH_BOUND_MS + 2 * MINUTE });
    move(w.runs[0] as WatchedRunFixture, "failing", 0);
    for (const minute of [0, 1, 2]) await w.tick(minute);
    const failed = [expect.objectContaining({ name: "unit-tests", failedAt: STEP })];
    expect(w.woken(w.taskIds[0] as string, "run-watch")).toMatchObject([
      { outcome: "first-failure", jobs: failed },
      { outcome: "timed-out", jobs: failed },
    ]);
  });

  it("ends a check watch at its bound with the checks its version's own read names", async () => {
    const w = world(1, { since: START - CHECK_WATCH_BOUND_MS + MINUTE });
    const quiet = await w.tick(0);
    expect(quiet.filter((request) => request.path.includes(REST_CHECKS))).toEqual([]);
    const last = await w.tick(1);
    expect(last.filter((request) => request.path.includes(REST_CHECKS))).toHaveLength(1);
    expect(w.woken(w.taskIds[0] as string, "checks-settled")).toMatchObject([
      {
        outcome: "timed-out",
        checks: [
          { name: "unit-tests", state: "pending" },
          { name: "ci (run 1)", state: "pending" },
        ],
      },
    ]);
  });

  it.each(sequences([false, true], [], 3).filter((refused) => refused.length === 3))(
    "wakes for every run as before when GitHub refuses the batched requests of minutes %s, %s, %s",
    async (...refused) => {
      const cases = sequences(GOING, ENDED, 3);
      expect(cases).toHaveLength(6 + 3 * 6 + 9 * 6);
      const w = world(cases.length);
      for (let minute = 0; minute <= 3; minute++) {
        w.control.refuse = (_method, path) =>
          path === "/graphql" && refused[minute]
            ? new Response("Bad Gateway", { status: 502 })
            : undefined;
        for (const [at, run] of w.runs.entries()) {
          const state = cases[at]?.[minute];
          if (state || !ENDED.includes(cases[at]?.at(-1) as State))
            move(run, state ?? "passed", minute);
        }
        await w.tick(minute);
      }
      for (const [at, taskId] of w.taskIds.entries()) {
        const { run, checks } = expected(cases[at] ?? []);
        const name = cases[at]?.join();
        expect(w.woken(taskId, "run-watch"), name).toMatchObject(run);
        expect(w.woken(taskId, "run-watch"), name).toHaveLength(run.length);
        expect(w.woken(taskId, "checks-settled"), name).toMatchObject(checks);
        expect(w.woken(taskId, "checks-settled"), name).toHaveLength(checks.length);
      }
    },
  );

  const REFUSED_READS: Record<string, (path: string, body: string) => boolean> = {
    "the batched runs": (path: string, body: string) =>
      path === "/graphql" && body.includes("resource("),
    "the batched versions": (path: string, body: string) =>
      path === "/graphql" && body.includes("object("),
    "a finished run's own read": (path: string) => /\/actions\/runs\/\d+$/.test(path),
    "a finished version's own checks": (path: string) => path.includes(REST_CHECKS),
  };
  /**
   * The limits as GraphQL answers them, each a 200: with the type live answers
   * name, and as GitHub's page on GraphQL's rate limits describes them, a
   * spent hour told by its headers and a burst by its message.
   */
  const spentHour = (now: number) => ({
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(now / 1000 + 420),
  });
  const GRAPHQL_LIMITS: Record<string, { named: number; at: (now: number) => Response }> = {
    "graphql-typed": {
      named: 420,
      at: (now) =>
        Response.json(
          { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded." }] },
          { headers: spentHour(now) },
        ),
    },
    "graphql-spent": {
      named: 420,
      at: (now) =>
        Response.json(
          { errors: [{ message: "API rate limit exceeded." }] },
          { headers: spentHour(now) },
        ),
    },
    "graphql-secondary": {
      named: 60,
      at: () =>
        Response.json(
          { data: null, errors: [{ message: JSON.parse(SECONDARY_BODY).message }] },
          { headers: { "x-ratelimit-remaining": "4990" } },
        ),
    },
  };
  const kinds = [...GITHUB_LIMIT_KINDS, ...Object.keys(GRAPHQL_LIMITS)];
  it.each(
    kinds.flatMap((kind) =>
      Object.keys(REFUSED_READS)
        .filter((read) => !(kind in GRAPHQL_LIMITS) || read.startsWith("the batched"))
        .map((read) => [kind, read] as const),
    ),
  )(
    "asks GitHub nothing for the round between a %s refusal of %s and the time it named",
    async (kind, read) => {
      const w = world(3);
      await w.tick(0);
      // The first run finishes on the minute GitHub refuses.
      move(w.runs[0] as WatchedRunFixture, "passed", 1);
      w.control.refuse = (_method, path, body) => {
        if (!REFUSED_READS[read]?.(path, body)) return undefined;
        return (
          GRAPHQL_LIMITS[kind]?.at(Date.now()) ??
          githubLimitAnswer(kind as GithubLimitKind, Date.now())
        );
      };
      expect((await w.tick(1)).length).toBeGreaterThan(0);
      w.control.refuse = () => undefined;
      const named = GRAPHQL_LIMITS[kind]?.named ?? NAMED_SECONDS[kind as GithubLimitKind] ?? 60;
      const back = 1 + Math.max(1, Math.ceil(named / 60));
      for (let minute = 2; minute < back; minute++)
        expect(await w.tick(minute), `minute ${minute}`).toEqual([]);
      const asked = await w.tick(back);
      expect(asked.filter((request) => request.path === "/graphql").length).toBeGreaterThan(0);
      await w.tick(back + 1);
      await w.tick(back + 2);
      const [first, ...others] = w.taskIds as [string, ...string[]];
      expect(w.woken(first, "run-watch")).toMatchObject([{ outcome: "passed" }]);
      expect(w.woken(first, "checks-settled")).toMatchObject([{ outcome: "finished" }]);
      for (const id of others) {
        expect(w.woken(id, "run-watch")).toEqual([]);
        expect(w.woken(id, "checks-settled")).toEqual([]);
        expect(w.tasks.get(id)?.delivery?.runWatches).toHaveLength(1);
        expect(w.tasks.get(id)?.delivery?.ciWatch).toBeDefined();
      }
    },
  );
});
