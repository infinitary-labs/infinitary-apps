import type { TaskBoard, TaskBoardDelta, TaskView } from "@shared/tasks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneReads } from "../../../../../ios/Infinitary/CardRuntime/phoneReads";
import { COALESCE_MS, type ReadApi, ReadExecutor } from "./executor";

/**
 * A short task change passes a long board answer that waits its turn on the
 * link (docs/connection.md, "Pacing and liveness"), and each one used to make
 * the page ask for the whole board again.
 *
 * Rules, for the real executor and its `tasks.board` entry:
 * 1. Once everything on its way has arrived, each reader shows the computer's
 *    newest board, whole where it asked for the whole one.
 *    It finds out by itself that it missed a change once it hears a later one.
 * 2. A page asks for the board again only when it is told to read again, a
 *    reader asks for more than is held, an ask is refused, a change never
 *    reached it or an answer was built between two pushes; any other change
 *    costs no ask.
 *
 * Checked in every order of up to `LONGEST` events from each of `STARTS`.
 */
const LONGEST = 5;
const HAPPENS = [
  /** A task is added, and the page hears it ahead of any answer on its way. */
  "changes",
  /** A task is added, and the computer pushes it with its next change. */
  "writes",
  /** A task is added, and the page never hears it. */
  "missed",
  /** The computer pushes its whole board. */
  "snapshot",
  /** The computer answers the oldest ask with its board as it is now. */
  "builds",
  /** The oldest answer reaches the page. */
  "lands",
  /** The oldest ask is refused, as when the link drops. */
  "refused",
  /** A reader that needs the closed tasks too joins. */
  "opens",
  /** The page is told to read again, as when it is shown again. */
  "resync",
  /** The time a burst is held for passes. */
  "waits",
] as const;
type Happens = (typeof HAPPENS)[number];
const STARTS: Record<string, readonly Happens[]> = {
  "a page just opened": [],
  "a page holding the board without closed tasks": ["builds", "lands"],
  "a page reading the closed tasks too": ["builds", "lands", "opens", "waits"],
  "a page holding the whole board": [
    "opens",
    "waits",
    "builds",
    "lands",
    "waits",
    "builds",
    "lands",
  ],
  "a page told to read again": ["builds", "lands", "resync", "waits"],
};

const row = (id: string, more: object = {}) =>
  ({ id, title: id, status: "active", createdAt: 1, updatedAt: 1, ...more }) as unknown as TaskView;
const CLOSED = row("closed", { status: "done" });

function* everyOrder(length: number): Generator<Happens[]> {
  if (length === 0) yield [];
  else for (const rest of everyOrder(length - 1)) for (const one of HAPPENS) yield [...rest, one];
}

/** Lets every settled promise's handlers run: the executor chains three. */
const settle = async () => {
  for (let n = 0; n < 6; n += 1) await Promise.resolve();
};

function page() {
  let seq = 1;
  /** The newest board the computer pushed, which its next change builds on. */
  let pushed = 1;
  let unsent: TaskView[] = [];
  const added: TaskView[] = [];
  const board = (whole: boolean): TaskBoard => ({
    seq,
    at: 1,
    tasks: [...added, ...(whole ? [CLOSED] : [])],
    projects: [],
    links: [],
    ...(whole ? {} : { closedLeftOut: { done: { harbour: [CLOSED.id] } } }),
  });
  let asks = 0;
  let allowed = 1;
  /** A change the page never heard, with no later push to tell it so. */
  let missed = false;
  /** A refused ask the page waits to be told to make again. */
  let refused = false;
  /** The page heard a change since its newest ask. */
  let passed = false;
  const unbuilt: { build: () => void; refuse: () => void }[] = [];
  const built: (() => void)[] = [];
  const pushes = new Map<string, (payload: unknown) => void>();
  let resync = () => {};
  const api: ReadApi = {
    read: (_name, args) =>
      new Promise((resolve, reject) => {
        asks += 1;
        passed = false;
        unbuilt.push({
          build: () => {
            const answer = board((args as { closed?: false }).closed !== false);
            built.push(() => resolve(answer));
          },
          refuse: () => reject(new Error("The link dropped.")),
        });
      }),
    onEvent: () => () => {},
    onPush: (channel, listener) => {
      pushes.set(channel, listener);
      return () => pushes.delete(channel);
    },
    onResync: (listener) => {
      resync = listener;
      return () => {};
    },
  };
  const executor = new ReadExecutor(api);
  const stops: (() => void)[] = [];
  const shown: { whole: boolean; board?: TaskBoard }[] = [];
  const open = (whole: boolean) => {
    const reader: (typeof shown)[number] = { whole };
    shown.push(reader);
    const onValue = (value: unknown) => {
      reader.board = value as TaskBoard;
    };
    stops.push(
      executor.subscribe("tasks.board", whole ? {} : { closed: false }, {
        onValue,
        onError: () => {},
      }),
    );
  };
  open(false);
  const adds = () => {
    seq += 1;
    const task = row(`task-${seq}`);
    added.push(task);
    unsent.push(task);
  };
  const sent = () => {
    pushed = seq;
    unsent = [];
  };
  const does: Record<Happens, () => boolean> = {
    changes: () => {
      adds();
      const delta: TaskBoardDelta = {
        upserts: unsent,
        baseSeq: pushed,
        seq,
        at: 1,
        removed: [],
        projects: [],
        links: { added: [], removed: [] },
      };
      sent();
      missed = false;
      passed = true;
      pushes.get("inf:tasks:delta")?.(delta);
      return true;
    },
    writes: () => {
      adds();
      return true;
    },
    missed: () => {
      adds();
      sent();
      allowed += 1;
      missed = true;
      return true;
    },
    snapshot: () => {
      sent();
      missed = false;
      pushes.get("inf:tasks")?.(board(true));
      return true;
    },
    builds: () => {
      const ask = unbuilt.shift();
      if (seq > pushed) allowed += 1;
      ask?.build();
      return ask !== undefined;
    },
    lands: () => {
      const answer = built.shift();
      answer?.();
      return answer !== undefined;
    },
    refused: () => {
      const ask = unbuilt.shift();
      ask?.refuse();
      allowed += 1;
      // With no board to hold a change it heard, it asks again by itself.
      if (shown[0]?.board || !passed) refused = true;
      return ask !== undefined;
    },
    opens: () => {
      if (shown.length > 1) return false;
      allowed += 1;
      open(true);
      return true;
    },
    resync: () => {
      allowed += 1;
      missed = false;
      refused = false;
      resync();
      return true;
    },
    waits: () => {
      vi.advanceTimersByTime(COALESCE_MS);
      return true;
    },
  };
  /** False when it cannot happen now, such as an answer with no ask. */
  const step = async (one: Happens) => {
    const happened = does[one]();
    await settle();
    return happened;
  };
  return {
    step,
    /** Everything on its way arrives, once the page is told to read what it missed or was refused. */
    quiet: async () => {
      if (seq > pushed) await step("changes");
      if (missed || refused) await step("resync");
      const onItsWay = () => unbuilt.length + built.length + vi.getTimerCount() > 0;
      for (let turn = 0; turn < 12 && onItsWay(); turn += 1) {
        await step("waits");
        await step("builds");
        await step("lands");
      }
    },
    asks: () => ({ asks, allowed }),
    wrong: () =>
      shown.filter(
        ({ whole, board: held }) =>
          held?.seq !== seq ||
          added.some(({ id }) => !held.tasks.some((task) => task.id === id)) ||
          (whole && !held.tasks.includes(CLOSED)),
      ),
    stop: () => {
      for (const stop of stops) stop();
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe(`task changes that pass a board answer, in every order of up to ${LONGEST} events`, () => {
  it.each(Object.entries(STARTS))(
    "%s ends on the newest board and asks no more than it must",
    async (_name, start) => {
      let orders = 0;
      // The start of the last order that could not happen: no order with it can.
      let never: Happens[] = [];
      for (const order of everyOrder(LONGEST)) {
        if (never.length > 0 && never.every((one, at) => order[at] === one)) continue;
        const reader = page();
        for (const one of start) await reader.step(one);
        let possible = true;
        for (const [at, one] of order.entries()) {
          possible = await reader.step(one);
          if (possible) continue;
          never = order.slice(0, at + 1);
          break;
        }
        if (possible) {
          orders += 1;
          await reader.quiet();
          const { asks, allowed } = reader.asks();
          if (reader.wrong().length > 0 || asks > allowed)
            expect.fail(
              `${order.join(", ")}: ${asks} asks of ${allowed}, wrong: ${JSON.stringify(reader.wrong())}`,
            );
        }
        reader.stop();
      }
      expect(orders).toBeGreaterThan(3_000);
    },
  );
});

describe("a phone page whose board answer waits on the link while three tasks change", () => {
  const board = (seq: number, title: string): TaskBoard => ({
    seq,
    at: 1,
    tasks: [row("harbour", { title })],
    projects: [],
    links: [],
  });
  const opened = () => {
    const answers: ((board: TaskBoard) => void)[] = [];
    const titles: (string | undefined)[] = [];
    const reads = phoneReads((channel) =>
      channel === "inf:tasks:board"
        ? new Promise((done) => answers.push(done))
        : Promise.resolve([]),
    );
    const stop = reads.executor.subscribe(
      "tasks.board",
      {},
      { onValue: (value) => titles.push((value as TaskBoard).tasks[0]?.title), onError: () => {} },
    );
    const threePass = (answer: number) => {
      for (const [baseSeq, title] of [
        [90, "Mark the shoal"],
        [91, "Mark the wreck"],
        [92, "Mark the buoy"],
      ] as const)
        reads.push("inf:tasks:delta", {
          ...board(baseSeq + 1, title),
          baseSeq,
          upserts: [row("harbour", { title })],
          removed: [],
          links: { added: [], removed: [] },
        });
      answers[answer]?.(board(90, "Read the chart"));
    };
    return { reads, answers, titles, threePass, stop };
  };

  it("asks for the board once when it has just opened", async () => {
    const { answers, titles, threePass, stop } = opened();
    await vi.advanceTimersByTimeAsync(100);
    threePass(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect({ asks: answers.length, shown: titles.at(-1) }).toEqual({
      asks: 1,
      shown: "Mark the buoy",
    });
    stop();
  });

  it("asks for the board once when it is shown again", async () => {
    const { reads, answers, titles, threePass, stop } = opened();
    await vi.advanceTimersByTimeAsync(100);
    answers[0]?.(board(7, "Read the gauge"));
    await vi.advanceTimersByTimeAsync(1_000);
    reads.resync();
    await vi.advanceTimersByTimeAsync(100);
    threePass(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect({ asks: answers.length - 1, shown: titles.at(-1) }).toEqual({
      asks: 1,
      shown: "Mark the buoy",
    });
    stop();
  });
});
