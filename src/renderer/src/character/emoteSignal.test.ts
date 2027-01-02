import { afterEach, describe, expect, it } from "vitest";
import { requestCharacterTap, takeCharacterTap } from "./emoteSignal";
import { simulateReducedMotion } from "./reducedMotion";

afterEach(() => simulateReducedMotion(null));

describe("the tap command's request", () => {
  it("is dropped under Reduced motion, so nothing plays when motion returns", () => {
    simulateReducedMotion(true);
    requestCharacterTap();
    simulateReducedMotion(false);
    expect(takeCharacterTap()).toBe(false);
    requestCharacterTap();
    expect(takeCharacterTap()).toBe(true);
  });
});
