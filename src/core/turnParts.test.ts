import { describe, expect, it } from "vitest";
import { inTurns, type Parts } from "./turnParts";

// Intent: INA-6 part fix-task-detail-bursts — concurrent `inTurns` callers share
// one macrotask turn budget and yield through a timer so due timers (such as the
// 10 ms heartbeat) are never starved by N concurrent readers draining back-to-back.

function* busySteps(id: number, steps: number, busyMsPerStep: number): Parts<string> {
  for (let i = 0; i < steps; i += 1) {
    const end = performance.now() + busyMsPerStep;
    while (performance.now() < end) {
      // Hold CPU to exercise time-sliced yielding across concurrent generators.
    }
    yield;
  }
  return `done-${id}`;
}

describe("inTurns", () => {
  it("shares one macrotask turn budget across concurrent readers so timers run between slices", async () => {
    let timerTicks = 0;
    const heartbeat = setInterval(() => {
      timerTicks += 1;
    }, 10);

    let maxTurnWorkMs = 0;
    let currentTurnId = 0;
    let currentTurnWorkMs = 0;
    let turnResetScheduled = false;
    const trackTurn = <R>(run: () => R): R => {
      if (!turnResetScheduled) {
        turnResetScheduled = true;
        setImmediate(() => {
          turnResetScheduled = false;
          if (currentTurnWorkMs > maxTurnWorkMs) maxTurnWorkMs = currentTurnWorkMs;
          currentTurnWorkMs = 0;
          currentTurnId += 1;
        });
      }
      const start = performance.now();
      try {
        return run();
      } finally {
        currentTurnWorkMs += performance.now() - start;
      }
    };

    try {
      // 5 concurrent generators x 10 steps x 2 ms = ~100 ms total CPU.
      // With a shared 8 ms timer-yielded turn budget, timers must fire during the
      // burst and no single turn should drain all 5 generators' slices together.
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          inTurns(busySteps(idx, 10, 2), { sliceMs: 8, turn: trackTurn }),
        ),
      );
      expect(results).toEqual(["done-0", "done-1", "done-2", "done-3", "done-4"]);
      expect(timerTicks).toBeGreaterThanOrEqual(3);
      expect(currentTurnId).toBeGreaterThanOrEqual(4);
      expect(maxTurnWorkMs).toBeLessThan(35);
    } finally {
      clearInterval(heartbeat);
    }
  });

  it("isolates a throwing generator from concurrent peers in the shared queue", async () => {
    function* failing(): Parts<string> {
      yield;
      throw new Error("boom");
    }

    const [ok1, failed, ok2] = await Promise.allSettled([
      inTurns(busySteps(1, 3, 4), { sliceMs: 4 }),
      inTurns(failing(), { sliceMs: 4 }),
      inTurns(busySteps(2, 3, 4), { sliceMs: 4 }),
    ]);
    expect(ok1).toEqual({ status: "fulfilled", value: "done-1" });
    expect(failed.status).toBe("rejected");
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
