import { describe, expect, it } from "vitest";
import {
  advanceSimulation,
  type Box,
  birdScale,
  buildFlightPath,
  clipForFlight,
  createSimulation,
  FIRST_DWELL_SECONDS,
  flightOrientation,
  type Layout,
  type Point,
  perchesFromLayout,
  type Simulation,
  sampleFlight,
  type Viewport,
} from "./geometry";

/**
 * The sparrow's perch geometry and flight timeline (docs/sparrow.md):
 * perches follow the window's chrome, flights cross the window between
 * them, and a still frame never advances the clock.
 */

const VIEWPORT: Viewport = { width: 1200, height: 800 };

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`);
  return value;
}

function at<T>(items: readonly T[], index: number): T {
  return must(items[index], `item ${index}`);
}

function box(left: number, top: number, width: number, height: number): Box {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function layout(overrides: Partial<Layout> = {}): Layout {
  return {
    viewport: VIEWPORT,
    panels: [
      { id: "activity", header: box(12, 64, 276, 36) },
      { id: "tasks", header: box(912, 64, 276, 36) },
    ],
    topbar: box(0, 0, 1200, 52),
    topbarStart: box(90, 8, 330, 36),
    topbarActions: box(980, 8, 204, 36),
    topbarPill: box(535, 10, 130, 32),
    dock: box(240, 686, 720, 58),
    ...overrides,
  };
}

describe("perches from the window's chrome", () => {
  it("reads panel headers, the message box rim and the top bar's clearest gap", () => {
    const perches = perchesFromLayout(layout());
    expect(perches.map((perch) => perch.id)).toEqual([
      "panel:activity",
      "panel:tasks",
      "dock",
      "topbar",
    ]);
    const activity = at(perches, 0);
    expect(activity.kind).toBe("panel");
    expect(activity.y).toBe(64);
    expect(activity.x).toBeGreaterThan(12 + 20);
    expect(activity.x).toBeLessThan(12 + 276 - 20);
    expect(perches[2]).toMatchObject({ kind: "dock", y: 686 });
    // The widest top-bar gap is between the project pill and the action buttons.
    expect(perches[3]).toMatchObject({ kind: "topbar", y: 52 });
    const topbar = at(perches, 3);
    expect(topbar.x).toBeGreaterThan(665);
    expect(topbar.x).toBeLessThan(980);
  });

  it("leaves out hidden, tiny, off-window and cramped chrome", () => {
    const narrow = perchesFromLayout(
      layout({
        panels: [
          { id: "hidden", header: box(0, 64, 0, 0) },
          { id: "small", header: box(12, 64, 50, 36) },
          { id: "below", header: box(12, 798, 276, 36) },
        ],
        topbarStart: box(90, 8, 700, 36),
        topbarActions: box(800, 8, 384, 36),
        topbarPill: null,
        dock: null,
      }),
    );
    expect(narrow.map((perch) => perch.id)).toEqual([]);
  });

  it("keeps every perch inside the window's horizontal edges at a narrow size", () => {
    const small: Layout = {
      ...layout(),
      viewport: { width: 960, height: 640 },
      panels: [
        { id: "activity", header: box(12, 64, 276, 36) },
        { id: "edge", header: box(690, 64, 258, 36) },
      ],
      topbar: box(0, 0, 960, 52),
      topbarStart: box(90, 8, 290, 36),
      topbarActions: box(760, 8, 184, 36),
      topbarPill: box(420, 10, 120, 32),
      dock: box(120, 530, 720, 58),
    };
    for (const perch of perchesFromLayout(small)) {
      expect(perch.x).toBeGreaterThanOrEqual(34);
      expect(perch.x).toBeLessThanOrEqual(960 - 34);
      expect(perch.y).toBeGreaterThanOrEqual(0);
      expect(perch.y).toBeLessThan(640);
    }
  });

  it("drops a perch the moment its rail fold hides it, and reads it again when it returns", () => {
    const before = perchesFromLayout(layout());
    const folded = perchesFromLayout(
      layout({
        panels: layout().panels.map((panel) =>
          panel.id === "activity" ? { ...panel, header: box(0, 0, 0, 0) } : panel,
        ),
      }),
    );
    expect(before.some((perch) => perch.id === "panel:activity")).toBe(true);
    expect(folded.some((perch) => perch.id === "panel:activity")).toBe(false);
    expect(folded.map((perch) => perch.id)).toContain("panel:tasks");
  });
});

function firstFlight(): {
  perches: ReturnType<typeof perchesFromLayout>;
  sim: ReturnType<typeof createSimulation>;
} {
  const perches = perchesFromLayout(layout());
  let sim = createSimulation(perches, VIEWPORT);
  for (let step = 0; step < 200 && sim.phase !== "fly"; step++) {
    sim = advanceSimulation(sim, 0.05, perches, VIEWPORT);
  }
  expect(sim.phase).toBe("fly");
  return { perches, sim };
}

describe("the flight and rest cycle", () => {
  it("takes off after the first rest and crosses the window toward another perch", () => {
    const perches = perchesFromLayout(layout());
    let sim = createSimulation(perches, VIEWPORT);
    expect(sim.phase).toBe("perch");
    expect(sim.clip).toBe("Perch");
    for (let elapsed = 0; elapsed < FIRST_DWELL_SECONDS - 0.1; elapsed += 0.05) {
      sim = advanceSimulation(sim, 0.05, perches, VIEWPORT);
    }
    expect(sim.phase).toBe("perch");
    sim = advanceSimulation(sim, 0.2, perches, VIEWPORT);
    expect(sim.phase).toBe("fly");
    expect(sim.clip).toBe("Flap");
    const path = must(sim.path, "flight path");
    const target = must(
      perches.find((perch) => perch.id === path.toId),
      "flight target",
    );
    expect(path.toId).not.toBe("panel:activity");
    const start = at(perches, 0);
    expect(path.waypoints[0]).toEqual({ x: start.x, y: start.y });
    expect(path.waypoints[4]).toEqual({ x: target.x, y: target.y });
    // The middle of the spline is on the far side of the window from the panel it left.
    expect(path.waypoints[2].x).toBeGreaterThan(VIEWPORT.width * 0.6);
    for (let step = 0; step <= 20; step++) {
      const point = sampleFlight(path, step / 20);
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(VIEWPORT.width);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(VIEWPORT.height);
    }
  });

  it("flaps, glides mid-flight, and lands on a perch to rest again", () => {
    const perches = perchesFromLayout(layout());
    let sim = firstFlight().sim;
    const targetId = sim.targetId;
    const target = must(
      perches.find((perch) => perch.id === targetId),
      "landing perch",
    );
    const clips = new Set<string>();
    let landed = false;
    for (let step = 0; step < 400; step++) {
      sim = advanceSimulation(sim, 0.05, perches, VIEWPORT);
      clips.add(sim.clip);
      expect(Number.isFinite(sim.position.x)).toBe(true);
      expect(Number.isFinite(sim.position.y)).toBe(true);
      if (sim.phase === "perch") {
        landed = true;
        break;
      }
    }
    expect(landed).toBe(true);
    expect(sim.perchId).toBe(targetId);
    expect(sim.position).toEqual({ x: target.x, y: target.y });
    expect(clips).toContain("Flap");
    expect(clips).toContain("Glide");
    expect(sim.clip).toBe("Perch");
  });

  it("visits every perch in turn, so each panel, the dock and the top bar get a turn", () => {
    const perches = perchesFromLayout(layout());
    expect(perches.map((perch) => perch.kind)).toEqual(["panel", "panel", "dock", "topbar"]);
    let sim: Simulation = createSimulation(perches, VIEWPORT);
    const visited: string[] = [must(sim.perchId, "first perch")];
    for (let step = 0; step < 4_000 && visited.length < perches.length + 1; step++) {
      sim = advanceSimulation(sim, 0.1, perches, VIEWPORT);
      if (sim.phase !== "perch") continue;
      const id = must(sim.perchId, "landed perch");
      if (id !== visited[visited.length - 1]) visited.push(id);
    }
    expect(visited).toEqual(["panel:activity", "panel:tasks", "dock", "topbar", "panel:activity"]);
  });

  it("retargets when a perch disappears mid-flight and follows one that moves", () => {
    const perches = perchesFromLayout(layout());
    const { sim } = firstFlight();
    const targetId = must(sim.targetId, "target id");
    const moved = perches.map((perch) =>
      perch.id === targetId ? { ...perch, x: perch.x - 40, y: perch.y - 30 } : perch,
    );
    const followed = advanceSimulation(sim, 0.05, moved, VIEWPORT);
    const movedTarget = must(
      moved.find((perch) => perch.id === targetId),
      "moved perch",
    );
    expect(followed.targetId).toBe(targetId);
    expect(must(followed.path, "followed path").waypoints.at(-1)).toEqual({
      x: movedTarget.x,
      y: movedTarget.y,
    });
    const gone = moved.filter((perch) => perch.id !== targetId);
    let retargeted = advanceSimulation(sim, 0.05, gone, VIEWPORT);
    for (let step = 0; step < 400 && retargeted.phase === "fly"; step++) {
      retargeted = advanceSimulation(retargeted, 0.05, gone, VIEWPORT);
    }
    expect(retargeted.phase).toBe("perch");
    expect(gone.map((perch) => perch.id)).toContain(retargeted.perchId);
  });

  it("keeps the still frame still at dt 0 and snaps to another perch when one is folded away", () => {
    const perches = perchesFromLayout(layout());
    let still = createSimulation(perches, VIEWPORT);
    for (let step = 0; step < 300; step++) {
      still = advanceSimulation(still, 0, perches, VIEWPORT);
    }
    expect(still.phase).toBe("perch");
    expect(still.time).toBe(0);
    expect(still.clip).toBe("Perch");
    const folded = perches.filter((perch) => perch.id !== still.perchId);
    const snapped = advanceSimulation(still, 0, folded, VIEWPORT);
    expect(snapped.phase).toBe("perch");
    expect(snapped.perchId).not.toBe(still.perchId);
    expect(folded.map((perch) => perch.id)).toContain(snapped.perchId);
  });

  it("follows a moved panel header while perched", () => {
    const perches = perchesFromLayout(layout());
    const sim = createSimulation(perches, VIEWPORT);
    const moved = perches.map((perch, index) =>
      index === 0 ? { ...perch, x: perch.x + 30, y: perch.y + 12 } : perch,
    );
    const followed = advanceSimulation(sim, 0.016, moved, VIEWPORT);
    const movedPerch = at(moved, 0);
    expect(followed.position).toEqual({ x: movedPerch.x, y: movedPerch.y });
  });

  it("gives sensible facing and size for flight and perch", () => {
    const { perches, sim } = firstFlight();
    const path = must(sim.path, "flight path");
    const atMid = flightOrientation(path, 0.5);
    expect(Number.isFinite(atMid.yaw)).toBe(true);
    expect(Number.isFinite(atMid.pitch)).toBe(true);
    expect(Math.abs(atMid.roll)).toBeLessThanOrEqual(0.38);
    expect(Math.abs(atMid.yaw)).toBeLessThanOrEqual(Math.PI);
    expect(clipForFlight(0.1)).toBe("Flap");
    expect(clipForFlight(0.5)).toBe("Glide");
    expect(clipForFlight(0.8)).toBe("Flap");
    expect(birdScale(VIEWPORT)).toBe(350);
    expect(birdScale({ width: 960, height: 640 })).toBeLessThan(300);
    expect(birdScale({ width: 1000, height: 400 })).toBeGreaterThanOrEqual(240);
    expect(
      perches.some(
        (perch) =>
          perch.id === path.toId &&
          perch.x === path.waypoints[4].x &&
          perch.y === path.waypoints[4].y,
      ),
    ).toBe(true);
  });

  it("keeps a path endpoint at the target and all waypoints in the window", () => {
    const from: Point = { x: 120, y: 700 };
    const target = { id: "panel:far", kind: "panel" as const, x: 1080, y: 64 };
    const path = buildFlightPath(from, target, 0, VIEWPORT);
    expect(path.waypoints.at(-1)).toEqual({ x: target.x, y: target.y });
    for (const point of path.waypoints) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(VIEWPORT.width);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(VIEWPORT.height);
    }
    expect(path.duration).toBeGreaterThanOrEqual(3.4);
    expect(path.duration).toBeLessThanOrEqual(6.2);
  });
});
