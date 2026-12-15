import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PlacedEvent, type PlacedEventRecord, workRequests } from "@shared/work";
import { WORK_SAVE_ORDER } from "@shared/workUpdate";
import { describe, expect, test, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { OUTBOX_RETRY_MS } from "./outboxWriter";
import { PlacedTasks } from "./placedTasks";
import { SessionHost } from "./sessionHost";
import { type OutboxTask, REPLAY_BUDGET_BYTES, SessionHostOutbox } from "./sessionHostOutbox";

// Intent: a computer that runs work, started again after a long time out of
// reach with a large backlog of events its home has not kept, ran out of
// JavaScript heap: its start read every task's whole outbox into memory, and
// it sent every task's backlog at once. Its start now reads each outbox a
// line at a time and its requests share one budget, while the home still
// receives each task's events in order and once, a start goes on from the
// home's saved `kept`, and an older home's save and send rules hold. Each
// request reads its events from the outbox, so a read that fails is tried
// again, once at a time.

/** About the size of one streamed text event in the backlog that ran out of heap. */
const TEXT = 8 * 1024;

/** One streamed text event of `task`'s turn. */
const said = (task: string, text: string): PlacedEvent => ({
  type: "assistant_delta",
  taskId: task,
  text,
});

const delta = (task: string, seq: number): PlacedEvent => said(task, `${seq}: ${"a".repeat(TEXT)}`);

/** What a computer that quit left in one task's folder. */
type Left = {
  /** Every event in its outbox, numbered from 1, none of them kept by the home. */
  events: readonly PlacedEvent[];
  /** Its `state.json` past a running turn. */
  state: Record<string, unknown>;
};

/** A task folder as a computer that quit with `events` unsent leaves it. */
function leave(root: string, task: string, { events, state }: Left): void {
  const dir = join(root, "tasks", task);
  mkdirSync(dir, { recursive: true });
  const lines = events.map((event, i) =>
    JSON.stringify({ seq: i + 1, at: 1_797_064_006_000 + i, event }),
  );
  writeFileSync(join(dir, "outbox.jsonl"), `${lines.join("\n")}\n`);
  writeFileSync(
    join(dir, "state.json"),
    `${JSON.stringify({ turn: 1, closed: false, ...state })}\n`,
  );
}

/**
 * The home's side of `inf:work:events` as `PlacedRequests.events` keeps it:
 * it skips what it has, stops at a gap, and keeps for good only at a turn's
 * end, here every `keptEvery` events.
 */
function home(keptEvery: number) {
  const keptOf = (through: number) => Math.floor(through / keptEvery) * keptEvery;
  const tasks = new Map<string, { through: number; applied: number[] }>();
  const of = (task: string) => {
    let taken = tasks.get(task);
    if (!taken) {
      taken = { through: 0, applied: [] };
      tasks.set(task, taken);
    }
    return taken;
  };
  return {
    of,
    take(task: string, events: readonly PlacedEventRecord[]) {
      const taken = of(task);
      for (const { seq } of events) {
        if (seq <= taken.through) continue;
        if (seq !== taken.through + 1) break;
        taken.applied.push(seq);
        taken.through = seq;
      }
      return { through: taken.through, kept: keptOf(taken.through) };
    },
    /** It restarts, and holds only what it kept for good. */
    restart(task: string) {
      const taken = of(task);
      taken.through = keptOf(taken.through);
      taken.applied = taken.applied.slice(0, taken.through);
    },
  };
}

/** The one request each check's home is asked, `inf:work:events`, as its contract reads it. */
const asked = (args: unknown) => workRequests["inf:work:events"].request.parse(args)[0];

const bind = async (): Promise<never> => {
  throw new Error("No conversation opens in this check.");
};

/** Lets every answer's follow-on requests run: each is asked within a turn of the loop. */
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
};

const UPDATE_FIRST_MATE = /update the first mate/i;

const numbers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("a start with a large backlog of unsent events", () => {
  test("sends every task's backlog within one budget while the home holds its answers, each in order and once", async () => {
    const root = scratchDir("infinitary-bounded-replay-");
    const names = Array.from({ length: 20 }, (_, i) => `backlog-${i}`);
    for (const task of names)
      leave(root, task, {
        events: numbers(1, 200).map((seq) => delta(task, seq)),
        state: { seq: 200, kept: 0 },
      });
    const tasks = new PlacedTasks(root);
    const theHome = home(50);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let carried = 0;
    let most = 0;
    let largest = 0;
    const host = new SessionHost({
      tasks,
      factories: {},
      bind,
      log: () => {},
      ask: async (_channel, args) => {
        const { task, events } = asked(args);
        const bytes = events.reduce((sum, record) => sum + JSON.stringify(record).length + 1, 0);
        for (const record of events) largest = Math.max(largest, JSON.stringify(record).length + 1);
        carried += bytes;
        most = Math.max(most, carried);
        await held;
        carried -= bytes;
        return theHome.take(task, events);
      },
    });
    try {
      host.reached();
      // Unbounded, the 20 tasks' 200 events of about 8 KB would ask about 32 MB at once.
      expect(most).toBeGreaterThan(REPLAY_BUDGET_BYTES / 2);
      expect(most).toBeLessThanOrEqual(REPLAY_BUDGET_BYTES + largest);
      release();
      await vi.waitFor(
        () => expect(names.map((task) => theHome.of(task).through)).toEqual(names.map(() => 200)),
        { timeout: 30_000 },
      );
      await tasks.outboxWritten();
      expect(most).toBeLessThanOrEqual(REPLAY_BUDGET_BYTES + largest);
      for (const task of names) {
        expect(theHome.of(task).applied).toEqual(numbers(1, 200));
        expect(tasks.state(task).kept).toBe(200);
      }
    } finally {
      release();
      await host.close();
    }
  }, 40_000);

  test("holds none of the backlog from its start: each event goes as the outbox holds it when it is sent", async () => {
    const root = scratchDir("infinitary-unheld-start-");
    const task = "unheld";
    const outbox = (version: string) => ({
      events: numbers(1, 5).map((seq) => said(task, `${seq}: ${version}`)),
      state: { seq: 5, kept: 0 },
    });
    leave(root, task, outbox("as the start found it"));
    const sent: PlacedEventRecord[] = [];
    const host = new SessionHost({
      tasks: new PlacedTasks(root),
      factories: {},
      bind,
      log: () => {},
      ask: async (_channel, args) => {
        const { events } = asked(args);
        sent.push(...events);
        return { through: events.at(-1)?.seq ?? 0, kept: 0 };
      },
    });
    try {
      // The same events, written over once the start has read the outbox:
      // a start that held them would send them as it found them.
      leave(root, task, outbox("as it is sent"));
      host.reached();
      await vi.waitFor(() => expect(sent.map(({ seq }) => seq)).toEqual(numbers(1, 5)));
      expect(sent.map(({ event }) => event)).toEqual(outbox("as it is sent").events);
    } finally {
      await host.close();
    }
  });

  test("sends again from the home's kept after the home restarts or this computer quits mid-backlog, and the home takes each event once", async () => {
    const root = scratchDir("infinitary-interrupted-replay-");
    const task = "interrupted";
    leave(root, task, {
      events: numbers(1, 300).map((seq) => delta(task, seq)),
      state: { seq: 300, kept: 0 },
    });
    const theHome = home(100);
    const firstAsks: number[][] = [];
    let quit = false;
    const tasks = new PlacedTasks(root);
    const first = new SessionHost({
      tasks,
      factories: {},
      bind,
      log: () => {},
      ask: async (_channel, args) => {
        const request = asked(args);
        firstAsks.push(request.events.map(({ seq }) => seq));
        // The home restarts as the third request arrives, so it answers with less than was sent.
        if (firstAsks.length === 3) theHome.restart(task);
        const answer = theHome.take(request.task, request.events);
        if (answer.through < 200) return answer;
        // The home takes this request, but this computer quits before its answer.
        quit = true;
        return new Promise(() => {});
      },
    });
    first.reached();
    await vi.waitFor(() => expect(quit).toBe(true));
    for (const each of firstAsks) expect(each).toEqual(numbers(each[0] ?? 0, each.at(-1) ?? 0));
    expect(firstAsks[1]?.[0]).toBe((firstAsks[0]?.at(-1) ?? 0) + 1);
    expect(firstAsks[3]?.[0]).toBe(101);
    const tookBeforeQuit = theHome.of(task).through;
    await first.close();
    const kept = new PlacedTasks(root).state(task).kept;
    expect(kept).toBe(100);
    expect(tookBeforeQuit).toBeGreaterThanOrEqual(200);

    const restarted = new PlacedTasks(root);
    const secondAsks: number[][] = [];
    const second = new SessionHost({
      tasks: restarted,
      factories: {},
      bind,
      log: () => {},
      ask: async (_channel, args) => {
        const request = asked(args);
        secondAsks.push(request.events.map(({ seq }) => seq));
        return theHome.take(request.task, request.events);
      },
    });
    try {
      second.reached();
      await vi.waitFor(() => expect(theHome.of(task).through).toBe(300), { timeout: 10_000 });
      await restarted.outboxWritten();
      // The start sends again from after `kept`; the home answers what it
      // took before the quit, and the next request goes on from there.
      expect(secondAsks[0]?.[0]).toBe(kept + 1);
      expect(secondAsks[1]?.[0]).toBe(tookBeforeQuit + 1);
      for (const each of secondAsks) expect(each).toEqual(numbers(each[0] ?? 0, each.at(-1) ?? 0));
      expect(secondAsks.at(-1)?.at(-1)).toBe(300);
      expect(theHome.of(task).applied).toEqual(numbers(1, 300));
      expect(restarted.state(task).kept).toBe(300);
    } finally {
      await second.close();
    }
  });

  test("numbers on from the outbox past a stale state, ends the continuation it began, and holds an older home's save and send at an Antigravity turn's end", async () => {
    const root = scratchDir("infinitary-recovery-compat-");
    const task = "compat";
    const antigravityEnd: PlacedEvent = {
      type: "turn_ended",
      turn: 1,
      outcome: "done",
      undelivered: [],
      state: {
        sessionId: "antigravity-session",
        backend: "antigravity",
        controlProfile: {
          steer: "followup-queue",
          interruptGranularity: "turn",
          quotaEvents: false,
          backgroundWork: "client",
          failureSignals: "text",
        },
        streaming: false,
      },
    };
    // `state.json` may come back older than the outbox after a power loss,
    // and an older helper kept a continuation's start only in the outbox.
    leave(root, task, {
      events: [
        delta(task, 1),
        delta(task, 2),
        delta(task, 3),
        { type: "continuation_started" },
        delta(task, 5),
        antigravityEnd,
      ],
      state: { seq: 3, kept: 2 },
    });
    const tasks = new PlacedTasks(root);
    const sent: number[] = [];
    const host = new SessionHost({
      tasks,
      factories: {},
      bind,
      log: () => {},
      ask: async (_channel, args) => {
        const { events } = asked(args);
        sent.push(...events.map(({ seq }) => seq));
        const through = events.at(-1)?.seq ?? 0;
        return { through, kept: 2 };
      },
    });
    try {
      await tasks.outboxWritten();
      const outbox = tasks.outbox(task, 2);
      expect(outbox.map(({ seq }) => seq)).toEqual([3, 4, 5, 6, 7]);
      expect(outbox.at(-1)?.event).toMatchObject({ type: "continuation_ended", interrupted: true });
      await expect(host.answer(WORK_SAVE_ORDER, [])).rejects.toThrow(UPDATE_FIRST_MATE);
      host.reached();
      await settle();
      expect(sent).toEqual([3, 4, 5]);
    } finally {
      await host.close();
    }
  });

  test("reads an outbox it could not read again once a second, however often the task is pumped meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const root = scratchDir("infinitary-unreadable-outbox-");
    const task = "unreadable";
    leave(root, task, {
      events: numbers(1, 3).map((seq) => delta(task, seq)),
      state: { seq: 3, kept: 0 },
    });
    const tasks = new PlacedTasks(root);
    const logs: string[] = [];
    const sent: number[] = [];
    const held: OutboxTask = {
      task,
      state: tasks.state(task),
      outbox: [],
      unwritten: [],
      synced: 3,
      through: 0,
      sending: false,
      refused: false,
      flushes: [],
      removed: false,
    };
    const outbox = new SessionHostOutbox(
      {
        tasks,
        ask: async (_channel, args) => {
          const { events } = asked(args);
          sent.push(...events.map(({ seq }) => seq));
          return { through: events.at(-1)?.seq ?? 0, kept: 0 };
        },
      },
      {
        held: () => [held],
        now: Date.now,
        log: (line) => logs.push(line),
        stopped: () => false,
        live: () => true,
        updateHolding: () => false,
        homeTakesAntigravity: () => true,
      },
    );
    // A folder where the outbox was: it opens, and every read of it fails.
    const file = join(root, "tasks", task, "outbox.jsonl");
    rmSync(file);
    mkdirSync(file);
    try {
      for (let i = 0; i < 5; i++) outbox.pump(held);
      expect(logs).toHaveLength(1);
      vi.advanceTimersByTime(OUTBOX_RETRY_MS);
      expect(logs).toHaveLength(2);
      rmSync(file, { recursive: true });
      leave(root, task, {
        events: numbers(1, 3).map((seq) => delta(task, seq)),
        state: { seq: 3, kept: 0 },
      });
      vi.advanceTimersByTime(OUTBOX_RETRY_MS);
      await vi.waitFor(() => expect(sent).toEqual([1, 2, 3]));
      expect(logs).toHaveLength(2);
    } finally {
      vi.useRealTimers();
      await tasks.outboxWritten();
    }
  });
});
