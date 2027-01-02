import { afterEach, describe, expect, it, vi } from "vitest";
import { inTurns, type Parts, TURN_SLICE_MS } from "./turnParts";

// Concurrent `inTurns` readers share one `TURN_SLICE_MS` budget per event-loop
// turn so a burst never drains every reader's slice before giving the turn back.
// Turns are marked by a self-requeuing `setImmediate` registered before the
// readers, never a microtask callback and never a real timer's delay.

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
  it("shares one turn budget across concurrent readers on both opening and later event-loop turns", async () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const advance = (ms: number) => {
      clock += ms;
    };

    const turnWork: number[] = [];
    let workInTurn = 0;
    let slicesInTurn = 0;
    let startedAfterBudget = 0;
    let running = true;
    let marker: ReturnType<typeof setImmediate> | undefined;

    const markTurn = () => {
      if (slicesInTurn > 0) {
        turnWork.push(workInTurn);
        workInTurn = 0;
        slicesInTurn = 0;
      }
      if (running) marker = setImmediate(markTurn);
    };

    const observeTurn = <R>(run: () => R): R => {
      if (workInTurn >= TURN_SLICE_MS) startedAfterBudget += 1;
      const before = clock;
      slicesInTurn += 1;
      try {
        return run();
      } finally {
        workInTurn += clock - before;
      }
    };

    // Each step advances the hand-driven clock by 5 ms, so two steps spend
    // 10 ms (> TURN_SLICE_MS = 8 ms) and exhaust the shared turn budget.
    const stepMs = Math.ceil(TURN_SLICE_MS / 2) + 1;
    let results: string[];
    try {
      // Start the burst inside an immediate and queue the marker before the
      // readers so each mark runs at the start of the next event-loop pass.
      await new Promise<void>((resolve) => setImmediate(resolve));
      marker = setImmediate(markTurn);
      results = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          inTurns(stepped(idx, 4, advance, stepMs), { turn: observeTurn }),
        ),
      );
      running = false;
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (slicesInTurn > 0) turnWork.push(workInTurn);
    } finally {
      running = false;
      if (marker) clearImmediate(marker);
    }

    const chargedPasses = turnWork.filter((ms) => ms > 0);
    expect(results).toEqual(["done-0", "done-1", "done-2", "done-3", "done-4"]);
    expect(startedAfterBudget).toBe(0);
    expect(chargedPasses).toEqual(Array(10).fill(stepMs * 2));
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
