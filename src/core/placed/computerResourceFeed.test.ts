import type { LoadRun } from "@shared/load";
import { type ComputerResourcesView, RESOURCE_REFRESH_MS } from "@shared/resources";
import { describe, expect, it, vi } from "vitest";
import { ComputerResourceFeed } from "./computerResourceFeed";

// INF-1621 piece 1: crew work, not a screen, must keep the shared reading alive.
describe("resource demand while crew work exists", () => {
  it("starts on task activity, shares the screen cadence, and stops when both demands end", async () => {
    vi.useFakeTimers();
    let working = false;
    let changed = () => {};
    let samples = 0;
    const feed = new ComputerResourceFeed({
      resources: {
        read: () => ({ status: "unknown", reason: "missing" }),
        refresh: async () => {
          samples++;
          return { status: "unknown", reason: "missing" };
        },
        sampledAt: () => undefined,
      },
      computers: () => [{ computerId: null, label: "This computer" }],
      onComputers: () => () => {},
      onWork: (listener) => {
        changed = listener;
        return () => {};
      },
      onContact: () => () => {},
      working: () => working,
      emit: () => {},
      now: () => Date.now(),
    });
    try {
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
      expect(samples).toBe(0);
      working = true;
      changed();
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
      expect(samples).toBe(2);
      working = false;
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS * 2);
      expect(samples).toBe(2);
    } finally {
      feed.dispose();
      vi.useRealTimers();
    }
  });
});

// INF-2420, approved on its card: a task change re-sent every computer's
// reading to every window. It re-sends only when crew work starts or a
// declared run moved. Since #1439 at most one push goes a round, so a moved
// run goes with the round's push rather than at once.
describe("what a task change re-sends", () => {
  it("sends when crew work starts, a moved run with the round's push, and nothing for other task writes", async () => {
    vi.useFakeTimers();
    let working = false;
    let worked = () => {};
    let runs: LoadRun[] = [];
    const sent: ComputerResourcesView[] = [];
    const feed = new ComputerResourceFeed({
      resources: {
        read: () => ({ status: "unknown", reason: "missing" }),
        refresh: async () => ({ status: "unknown", reason: "missing" }),
        sampledAt: () => undefined,
      },
      computers: () => [{ computerId: null, label: "This computer" }],
      onComputers: () => () => {},
      onWork: (listener) => {
        worked = listener;
        return () => {};
      },
      onContact: () => () => {},
      working: () => working,
      load: () => ({ status: "fresh", runs }),
      emit: (view) => sent.push(view),
      now: () => Date.now(),
    });
    try {
      worked();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(0);

      working = true;
      worked();
      await vi.advanceTimersByTimeAsync(0);
      const started = sent.length;
      expect(started).toBeGreaterThan(0);

      for (let write = 0; write < 10; write++) worked();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(started);

      const waiting: LoadRun = {
        id: "9b2f4c1e-6a3d-4e8b-9f17-2c5d8a0e4b61",
        taskId: "eed0fad6",
        demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
        state: "waiting",
        ahead: 1,
        reason: "line",
      };
      runs = [waiting];
      worked();
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
      expect(sent).toHaveLength(started + 1);
      expect(sent.at(-1)?.computers[0]?.load?.runs).toEqual([waiting]);

      // A run's age moves on every reading (INF-7916): an older wait is not a run that moved.
      runs = [{ ...waiting, ageMs: 76 * 60_000 }];
      for (let write = 0; write < 10; write++) worked();
      expect(sent).toHaveLength(started + 1);
    } finally {
      feed.dispose();
      vi.useRealTimers();
    }
  });
});

// #1439: every window viewing the home was cut together every few seconds while the home sent each
// about 10 MB/s, as readings sent far more often than once a round would. Whatever completes or
// changes within a round, one push goes, and it carries the state as it is when it goes.
it("sends at most one push a round, carrying the newest runs, however often readings and tasks change", async () => {
  vi.useFakeTimers();
  const runs: LoadRun[] = [];
  let worked = () => {};
  let contact: (contact: { deviceId: string }) => void = () => {};
  const sent: { at: number; joined: number; view: ComputerResourcesView }[] = [];
  const feed = new ComputerResourceFeed({
    resources: {
      read: () => ({ status: "unknown", reason: "missing" }),
      refresh: async () => ({ status: "unknown", reason: "missing" }),
      sampledAt: () => undefined,
    },
    computers: () => [
      { computerId: null, label: "This computer" },
      { computerId: "shop", label: "Workshop" },
      { computerId: "studio", label: "Studio" },
      { computerId: "attic", label: "Attic" },
    ],
    onComputers: () => () => {},
    onWork: (listener) => {
      worked = listener;
      return () => {};
    },
    onContact: (listener) => {
      contact = listener;
      return () => {};
    },
    working: () => true,
    load: (computerId) => (computerId === null ? { status: "fresh", runs: [...runs] } : undefined),
    emit: (view) => sent.push({ at: Date.now(), joined: runs.length, view }),
    now: () => Date.now(),
  });
  try {
    const start = Date.now();
    // Five rounds in which a task joins this computer's line and a work computer is reached again
    // every tenth of a round, each re-asking that computer's reading.
    for (let step = 0; step < 50; step++) {
      runs.push({
        id: `9b2f4c1e-6a3d-4e8b-9f17-2c5d8a0e${String(step).padStart(4, "0")}`,
        taskId: `eed0f${String(step).padStart(3, "0")}`,
        demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
        state: "waiting",
        ahead: step,
        reason: "line",
      });
      worked();
      contact({ deviceId: "shop" });
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS / 10);
    }
    expect(Date.now() - start).toBe(5 * RESOURCE_REFRESH_MS);
    expect(sent.map(({ at }) => at - start)).toEqual([0, 2_000, 4_000, 6_000, 8_000, 10_000]);
    expect(sent.map(({ view }) => view.computers[0]?.load?.runs.length)).toEqual(
      sent.map(({ joined }) => joined),
    );
    expect(sent.at(-1)?.view.computers[0]?.load?.runs).toHaveLength(50);
  } finally {
    feed.dispose();
    vi.useRealTimers();
  }
});

it("polls disk only while idle and returns to full sampling when work starts", async () => {
  // The disk-watch review keeps idle checks separate from CPU, memory and load demand.
  vi.useFakeTimers();
  let working = false;
  let workChanged = () => {};
  const running = vi.fn(async () => ({ status: "unknown", reason: "missing" }) as const);
  const observed: (string | null)[] = [];
  const feed = new ComputerResourceFeed({
    resources: {
      read: () => ({ status: "unknown", reason: "missing" }),
      refresh: running,
      sampledAt: () => undefined,
    },
    computers: () => [
      { computerId: null, label: "This computer" },
      { computerId: "shop", label: "Workshop" },
    ],
    idleDisk: {
      poll: (_id, accept) => accept(),
      observe: ({ computerId }) => observed.push(computerId),
    },
    onComputers: () => () => {},
    onWork: (listener) => {
      workChanged = listener;
      return () => {};
    },
    onContact: () => () => {},
    working: () => working,
    emit: () => {},
    now: () => Date.now(),
  });
  try {
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observed).toEqual([null, "shop"]);
    expect(running).not.toHaveBeenCalled();
    working = true;
    workChanged();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observed).toEqual([null, "shop"]);
    expect(running.mock.calls).toHaveLength(6);
  } finally {
    feed.dispose();
    vi.useRealTimers();
  }
});
