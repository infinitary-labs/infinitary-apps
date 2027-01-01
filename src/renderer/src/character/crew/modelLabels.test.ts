import { BATCH_GATE } from "@shared/batchGate";
import { describe, expect, it } from "vitest";
import { CAPTAIN_LIGHT, WAIT_LIGHT } from "./crewmate";
import { crewModelLabelPlacement, crewModelLabelsVisible } from "./modelLabels";
import { crewStateWordPlacement } from "./stateWords";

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

describe("names and state words beside a crewmate's ring", () => {
  const size = 30;
  const centre = 280;
  it.each([
    ["waiting-on-you", { captain: 1 }, CAPTAIN_LIGHT.ring * (1 + CAPTAIN_LIGHT.swell / 2)],
    ["background-wait", { wait: 1 }, WAIT_LIGHT.ring],
    ["batch", { wait: 1, batch: true as const }, BATCH_GATE.ring],
  ])("stand clear of the %s ring", (_, ring, reach) => {
    const frame = { x: 0, y: 0, size, ...ring };
    const name = crewModelLabelPlacement(frame, 560, 1);
    expect(name.y - name.lift).toBeLessThanOrEqual(centre - size * reach);
    const word = crewStateWordPlacement(frame, 560);
    expect(word.y + word.lift).toBeGreaterThanOrEqual(centre + size * reach);
  });
  it("stay at the solid's edge with no ring", () => {
    const frame = { x: 0, y: 0, size };
    expect(crewModelLabelPlacement(frame, 560, 1).lift).toBe(0);
    expect(crewStateWordPlacement(frame, 560).lift).toBe(0);
  });
});
