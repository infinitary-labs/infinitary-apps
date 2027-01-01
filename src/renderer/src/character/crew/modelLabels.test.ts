import { describe, expect, it } from "vitest";
import { seededRandom } from "../../../../../tests/helpers/seededRandom";
import { crewModelLabelPlacement, crewModelLabelsVisible, crewNameOpacity } from "./modelLabels";
import { CrewOrbit, DEFAULT_ORBIT } from "./orbit";
import { warpCrewmate } from "./warp";

describe("single active orbit labels", () => {
  it("hides an empty roster and shows any one occupied orbit", () => {
    expect(crewModelLabelsVisible([])).toBe(false);
    expect(crewModelLabelsVisible([{ plane: 0, phase: "orbiting" }])).toBe(true);
    expect(crewModelLabelsVisible([{ plane: 2, phase: "orbiting" }])).toBe(true);
    expect(crewModelLabelsVisible([{ phase: "orbiting" }])).toBe(true);
  });
  it("hides all names as soon as a second orbit appears and restores them on departure", () => {
    const inner = { plane: 0, phase: "orbiting" as const };
    const middle = { plane: 1, phase: "spawning" as const };
    expect(crewModelLabelsVisible([inner, inner])).toBe(true);
    expect(crewModelLabelsVisible([inner, middle])).toBe(false);
    expect(crewModelLabelsVisible([inner, { ...middle, phase: "leaving" }])).toBe(true);
    expect(crewModelLabelsVisible([{ ...inner, phase: "leaving" }])).toBe(false);
  });
  // The captain raised the count from eight (INF-1179) with labels becoming a
  // choice: "actually let's increase the threshold to 12".
  it("hides labels once the one orbit holds more than twelve crew", () => {
    const first = { plane: 0, phase: "orbiting" as const };
    expect(crewModelLabelsVisible(new Array(12).fill(first))).toBe(true);
    expect(crewModelLabelsVisible(new Array(13).fill(first))).toBe(false);
    expect(
      crewModelLabelsVisible([...new Array(12).fill(first), { ...first, phase: "leaving" }]),
    ).toBe(true);
  });
});

describe("crewModelLabelPlacement", () => {
  it("caps text in screen pixels and narrows it at the scaled canvas edge", () => {
    expect(crewModelLabelPlacement({ x: 0, y: 0, size: 25 }, 560, 0.75).width).toBe(128);
    expect(crewModelLabelPlacement({ x: 240, y: 0, size: 25 }, 560, 0.75).width).toBe(44);
    expect(crewModelLabelPlacement({ x: -240, y: 0, size: 25 }, 560, 0.75).width).toBe(44);
  });
});

// A name is read, so it never takes the depth fade that dims a crewmate's
// shape toward the back of the orbit.
describe("a name's opacity", () => {
  it("is full wherever its seated crewmate circles, in every seeded crew", () => {
    const random = seededRandom(20);
    let dimmedShapes = 0;
    for (let run = 0; run < 200; run++) {
      const model = new CrewOrbit(0, { ...DEFAULT_ORBIT }, random);
      const count = 1 + Math.floor(random() * 12);
      for (let i = 0; i < count; i++) model.spawn(`t${i}`, random() < 0.5 ? "working" : "idle", 0);
      const at = DEFAULT_ORBIT.spawnMs * 4 + Math.floor(random() * 600_000);
      for (const cm of model.update(at, true).crew) {
        if (cm.alpha < 0.8) dimmedShapes++;
        expect(crewNameOpacity(cm), `run ${run}, ${cm.id}`).toBe(1);
      }
    }
    expect(dimmedShapes).toBeGreaterThan(0);
  });

  it("stays full while the corkscrew warp takes its crewmate behind the first mate", () => {
    const model = new CrewOrbit(0, { ...DEFAULT_ORBIT }, seededRandom(20));
    for (let i = 0; i < 6; i++) model.spawn(`t${i}`, "working", 0);
    const { crew } = model.update(DEFAULT_ORBIT.spawnMs * 4, true);
    let dimmedShapes = 0;
    for (let tv = 0; tv < 10; tv += 0.25) {
      const warp = {
        variant: "corkscrew",
        et: 0.5,
        k: 1,
        sp: 1,
        tv,
        t: 0,
        coreR: 81,
        heat: 0,
      } as const;
      crew.forEach((cm, i) => {
        const f = { ...cm };
        warpCrewmate(f, i, crew.length, warp);
        if (f.alpha < cm.alpha * 0.8) dimmedShapes++;
        expect(crewNameOpacity(f), `${f.id} at ${tv}`).toBe(1);
      });
    }
    expect(dimmedShapes).toBeGreaterThan(0);
  });

  it("still takes every other dimming of its crewmate", () => {
    const cm = { alpha: 0.25 * 0.78, depthFade: 0.78, unfold: 0.5 };
    expect(crewNameOpacity(cm)).toBe(0.125);
  });
});
