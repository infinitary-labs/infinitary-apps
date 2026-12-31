import { afterEach, describe, expect, it, vi } from "vitest";
import { inTurns, type Parts, TURN_SLICE_MS } from "./turnParts";

// Concurrent `inTurns` readers share one `TURN_SLICE_MS` budget per event-loop
// turn so a burst never drains every reader's slice before giving the turn back.

function* stepped(
  id: number,
  steps: number,
  advanceClock: (ms: number) => void,
  msPerStep: number,
): Parts<string> {
  for (let i = 0; i < steps; i += 1) {
    advanceClock(msPerStep);
    yield;
  }
  return `done-${id}`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("inTurns", () => {
  it("shares one turn budget across concurrent readers and lets a due timer run between slices", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const advance = (ms: number) => {
      clock += ms;
    };

    const order: string[] = [];
    const turnWork: number[] = [];
    let workInTurn = 0;
    let startedAfterBudget = 0;
    let flushQueued = false;

    const observeTurn = <R>(run: () => R): R => {
      if (!flushQueued) {
        flushQueued = true;
        queueMicrotask(() => {
          flushQueued = false;
          turnWork.push(workInTurn);
          workInTurn = 0;
        });
      }
      if (workInTurn >= TURN_SLICE_MS) startedAfterBudget += 1;
      const before = clock;
      order.push("slice");
      try {
        return run();
      } finally {
        workInTurn += clock - before;
      }
    };

    // Each step advances the hand-driven clock by 5 ms, so two steps spend
    // 10 ms (> TURN_SLICE_MS = 8 ms) and exhaust the shared turn budget.
    const stepMs = Math.ceil(TURN_SLICE_MS / 2) + 1;
    let timerDone!: () => void;
    const timerSettled = new Promise<void>((resolve) => {
      timerDone = resolve;
    });
    setTimeout(() => {
      order.push("timer");
      timerDone();
    }, 0);

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        inTurns(stepped(idx, 4, advance, stepMs), { turn: observeTurn }),
      ),
    );
    await timerSettled;

    expect(results).toEqual(["done-0", "done-1", "done-2", "done-3", "done-4"]);
    expect(startedAfterBudget).toBe(0);
    expect(Math.max(...turnWork)).toBe(stepMs * 2);
    expect(turnWork.length).toBeGreaterThanOrEqual(10);
    const timerAt = order.indexOf("timer");
    const lastSliceAt = order.lastIndexOf("slice");
    expect(timerAt).toBeGreaterThan(0);
    expect(timerAt).toBeLessThan(lastSliceAt);
  });

  it("isolates a throwing generator from concurrent peers in the shared queue", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const advance = (ms: number) => {
      clock += ms;
    };
    const stepMs = TURN_SLICE_MS + 1;

    function* failing(): Parts<string> {
      advance(stepMs);
      yield;
      throw new Error("boom");
    }

    const [ok1, failed, ok2] = await Promise.allSettled([
      inTurns(stepped(1, 3, advance, stepMs)),
      inTurns(failing()),
      inTurns(stepped(2, 3, advance, stepMs)),
    ]);
    expect(ok1).toEqual({ status: "fulfilled", value: "done-1" });
    expect(failed.status).toBe("rejected");
    if (failed.status === "rejected") expect((failed.reason as Error).message).toBe("boom");
    expect(ok2).toEqual({ status: "fulfilled", value: "done-2" });
  });

  it("respects an explicit nextTurn hook when supplied", async () => {
    let hooks = 0;
    function* three(): Parts<number> {
      yield;
      yield;
      return 3;
    }
    const value = await inTurns(three(), {
      sliceMs: 0,
      nextTurn: (run) => {
        hooks += 1;
        queueMicrotask(run);
      },
    });
    expect(value).toBe(3);
    expect(hooks).toBe(2);
  });
});
