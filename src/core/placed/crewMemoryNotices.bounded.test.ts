import type { CrewMemoryEvent } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import { expect, test } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { InboxStore } from "../storage/inboxStore";
import { type CrewMemoryFacts, CrewMemoryNotices } from "./crewMemoryNotices";

// #2950's ask, checked over every short order of new reports, on the real notices, the real inbox
// and a lane that accepts each wake: a report of slowing queues a wake for its task only at the
// smaller of 1 GiB and a quarter of the ceiling (asked in the review of #3261) and at most once an
// hour, one that large queues it when that hour is over, and a report of a stop or a refusal
// always queues one. For a task woken before the app last started, the hour may count from that
// start. It promises no reminder while one stretch goes on, and says nothing of a lane that
// refuses (crewSteer.slowedWake.test.ts).
// Every order runs on the code itself rather than on a spec of it: the rule is one small class over
// one saved table, so a spec would restate it and still need these same runs to tie it to the code.
// Fixture: the event shapes of the lab VM and the reproduction PC (crewMemory.test.ts, windowsCrew.test.ts).
const HOUR = 3_600_000;
const GIB = 1_073_741_824;
/** The ceiling of #2950's computer, and of one with 2 GiB of memory. */
const WIDE = 24_910_000_000;
const NARROW = 536_870_912;
const NARROW_LIMIT = 134_217_728;
const START = 1_798_298_893_581;

type Shape = Pick<CrewMemoryEvent, "kind" | "memoryBytes" | "ceilingBytes" | "refused">;

type NamedShape = Shape & { id?: string };

const LARGE: Shape = { kind: "held", memoryBytes: GIB, ceilingBytes: WIDE };
const SMALL: Shape = { ...LARGE, memoryBytes: GIB - 1 };

const GAPS = [0, HOUR - 1, HOUR];

const shapesUnder = (ceilingBytes: number, limit: number): Shape[] => [
  { kind: "held", memoryBytes: limit - 1, ceilingBytes },
  { kind: "held", memoryBytes: limit, ceilingBytes },
  { kind: "held", refused: true, memoryBytes: 172_032, ceilingBytes },
  { kind: "stopped", memoryBytes: 172_032, ceilingBytes },
];

const COMPUTERS = [
  { computerId: null, shapes: shapesUnder(WIDE, GIB) },
  { computerId: "lab-vm", shapes: shapesUnder(NARROW, NARROW_LIMIT) },
];

/** One report as the app read it: `at` when, in which `run` of the app, and when that run started. */
type Told = Shape & { taskId: string; at: number; run: number; started: number; woke: boolean };

function lane() {
  const db = freshDatabase();
  /** `passed` is the time that truly passed, `wall` what the home's clock shows, `up` each computer's uptime. */
  const clock = {
    passed: 0,
    wall: START,
    home: "first" as "first" | "second",
    up: { first: 5 * HOUR, second: 105 * HOUR },
  };
  const inbox = new InboxStore(db, { now: () => clock.wall });
  const lines: CrewMemoryFacts[] = [];
  const woken: string[] = [];
  const start = () =>
    new CrewMemoryNotices({
      open: () => true,
      lane: inbox,
      activity: (_taskId, facts) => lines.push(facts),
      steer: (taskId, wake) => {
        if (wake.once) inbox.enqueueSteerOnce(taskId, { ...wake, once: wake.once });
        woken.push(taskId);
      },
      uptimeMs: () => clock.up[clock.home],
    });
  let notices = start();
  let run = 0;
  let started = clock.passed;
  let sequence = 0;
  return {
    db,
    clock,
    lines,
    pass(ms: number) {
      clock.passed += ms;
      clock.wall += ms;
      clock.up.first += ms;
      clock.up.second += ms;
    },
    freshNotices: () => {
      notices = start();
      run += 1;
      started = clock.passed;
    },
    /** One event, new unless it names its `id`, read twice as the feed repeats it; answers whether it woke the task. */
    see(
      taskId: string,
      computerId: string | null,
      { id = `mfz3k1-${++sequence}`, ...shape }: NamedShape,
    ): Told {
      const event: CrewMemoryEvent = {
        ...shape,
        id,
        taskId,
        agoMs: 0,
      };
      // The notices read only a computer's id, label and crew events, all given here.
      const view = {
        computers: [
          {
            computerId,
            label: "Lab VM",
            load: {
              status: "fresh",
              runs: [],
              crew: { ceilingBytes: event.ceilingBytes, events: [event] },
            },
          },
        ],
      } as unknown as ComputerResourcesView;
      const before = woken.length;
      notices.observe(view);
      notices.observe(view);
      expect(woken.slice(before).every((task) => task === taskId)).toBe(true);
      expect(woken.length - before).toBeLessThanOrEqual(1);
      return { ...shape, taskId, at: clock.passed, run, started, woke: woken.length > before };
    },
  };
}

type Lane = ReturnType<typeof lane>;

const slowing = (told: Told) => told.kind === "held" && !told.refused;

const wokeWithinTheHour = (earlier: Told, event: Told) =>
  earlier.taskId === event.taskId &&
  slowing(earlier) &&
  earlier.woke &&
  event.at - earlier.at < HOUR;

const mayWaitForItsRun = (earlier: Told, event: Told) =>
  earlier.taskId === event.taskId &&
  slowing(earlier) &&
  earlier.woke &&
  earlier.run !== event.run &&
  event.at - event.started < HOUR;

/** What the rule forbids in one order of events, or undefined when it holds. */
function broken(told: Told[]): string | undefined {
  return told.map((event, index) => fault(event, told.slice(0, index))).find(Boolean);
}

function fault(event: Told, before: Told[]): string | undefined {
  if (!slowing(event)) return event.woke ? undefined : "a stop or refusal woke nobody";
  const limit = event.ceilingBytes === NARROW ? NARROW_LIMIT : GIB;
  if (event.memoryBytes < limit)
    return event.woke ? "slowing below the limit woke its task" : undefined;
  const recent = before.some((earlier) => wokeWithinTheHour(earlier, event));
  if (event.woke) return recent ? "slowing woke one task twice within an hour" : undefined;
  return recent || before.some((earlier) => mayWaitForItsRun(earlier, event))
    ? undefined
    : "slowing at the limit woke nobody once the hour was over";
}

type Orders<Step> = {
  steps: readonly Step[];
  length: number;
  check: (order: Step[], index: number) => unknown;
};

/** Runs `check` on every order of `length` steps, and answers how many there were and the first faults. */
function everyOrder<Step>(db: Lane["db"], { steps, length, check }: Orders<Step>) {
  const faults: unknown[] = [];
  const orders = steps.length ** length;
  db.exec("BEGIN");
  for (let index = 0; index < orders; index++) {
    const order = Array.from({ length }, (_, place) => {
      const step = steps[Math.floor(index / steps.length ** place) % steps.length];
      if (step === undefined) throw new Error("no such step");
      return step;
    });
    const why = check(order, index);
    if (why && faults.length < 3) faults.push({ why, order });
  }
  db.exec("COMMIT");
  return { orders, faults };
}

test.each([
  ["one notices object", false],
  ["a fresh notices object before every event", true],
])("keeps the rule in every order of three events, with %s", (_name, fresh) => {
  const h = lane();
  try {
    const steps = COMPUTERS.flatMap(({ computerId, shapes }, task) =>
      shapes.flatMap((shape) => GAPS.map((gap) => ({ shape, gap, computerId, task }))),
    );
    const { orders, faults } = everyOrder(h.db, {
      steps,
      length: 3,
      check: (order, index) => {
        const told: Told[] = [];
        for (const { shape, gap, computerId, task } of order) {
          h.pass(gap);
          if (fresh) h.freshNotices();
          const taskId = `${task}-${index}`;
          told.push(h.see(taskId, computerId, shape));
        }
        return broken(told);
      },
    });
    expect(faults).toEqual([]);
    expect(orders).toBe(13_824);
    // Pressure stays visible: every event wrote its Activity line, woken or not.
    expect(h.lines).toHaveLength(orders * 3);
  } finally {
    h.db.close();
  }
});

// The hour is time that truly passed. A changed clock moves nothing, and after the app restarts,
// here or on another computer, when less is known, a wake comes late and never early. The two
// homes differ only in their clocks: a container can share its machine's identity and host name.
const HAPPENINGS: Record<string, (h: Lane) => void> = {
  nothing: () => {},
  "clock back a day": (h) => {
    h.clock.wall -= 24 * HOUR;
  },
  "clock on a day": (h) => {
    h.clock.wall += 24 * HOUR;
  },
  "app restarted": (h) => h.freshNotices(),
  "computer restarted": (h) => {
    h.clock.up[h.clock.home] = 0;
    h.freshNotices();
  },
  "home moved": (h) => {
    h.clock.home = h.clock.home === "first" ? "second" : "first";
    h.freshNotices();
  },
};

test("counts an hour that truly passed, whatever the clock, a restart or a move of the home does", () => {
  const h = lane();
  try {
    const steps = Object.keys(HAPPENINGS).flatMap((name) => GAPS.map((gap) => ({ name, gap })));
    const { orders, faults } = everyOrder(h.db, {
      steps,
      length: 3,
      check: (order, index) => {
        const taskId = `t-${index}`;
        const told: Told[] = [];
        for (const { name, gap } of order) {
          HAPPENINGS[name]?.(h);
          h.pass(gap);
          told.push(h.see(taskId, null, LARGE));
        }
        return broken(told);
      },
    });
    expect(faults).toEqual([]);
    expect(orders).toBe(5_832);
  } finally {
    h.db.close();
  }
});

// #2950: a computer whose clock was set back can repeat a report for longer than the hour, and a
// restarted home reads it again. The task may have recovered since, but one that has grown, or is
// slowed anew, has not.
test.each(["app restarted", "computer restarted", "home moved"])(
  "judges a repeated report once, and hears a new one an hour after: %s",
  (name) => {
    const h = lane();
    try {
      expect(h.see("t", null, { ...LARGE, id: "woke" }).woke).toBe(true);
      h.pass(HOUR / 2);
      expect(h.see("t", null, { ...LARGE, id: "held-back" }).woke).toBe(false);
      expect(h.see("t", null, { ...SMALL, id: "small" }).woke).toBe(false);
      HAPPENINGS[name]?.(h);
      h.pass(HOUR - 1);
      expect(h.see("t", null, LARGE).woke).toBe(false);
      h.pass(1);
      expect(h.see("t", null, LARGE).woke).toBe(true);
      h.pass(HOUR);
      expect(h.see("t", null, { ...LARGE, id: "woke" }).woke).toBe(false);
      expect(h.see("t", null, { ...LARGE, id: "held-back" }).woke).toBe(false);
      expect(h.see("t", null, { ...LARGE, id: "small" }).woke).toBe(true);
    } finally {
      h.db.close();
    }
  },
);
