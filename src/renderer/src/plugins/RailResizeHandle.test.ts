import { describe, expect, it } from "vitest";
import { railWidthAfterKey, stepStart } from "./RailResizeHandle";

/**
 * The captain's scope: drag the inner edge of a rail to set its width, with
 * keyboard access. Each width below is worked out by hand from a 1440 px
 * window (most a rail may take: half of what the window has beyond 360 px = 540 px) and a rail at 320 px.
 */
const press = (key: string, shiftKey = false) => ({ key, shiftKey });

describe("the keys of a rail's resize handle", () => {
  it("widens the left rail with Right and the right rail with Left, 16 px a press", () => {
    expect(railWidthAfterKey("left", press("ArrowRight"), 320, 1440)).toBe(336);
    expect(railWidthAfterKey("right", press("ArrowLeft"), 320, 1440)).toBe(336);
    expect(railWidthAfterKey("left", press("ArrowLeft"), 320, 1440)).toBe(304);
    expect(railWidthAfterKey("right", press("ArrowRight"), 320, 1440)).toBe(304);
  });

  it("steps 64 px with Shift", () => {
    expect(railWidthAfterKey("left", press("ArrowRight", true), 320, 1440)).toBe(384);
  });

  it("stops at the narrowest and at the widest the window allows", () => {
    expect(railWidthAfterKey("left", press("ArrowLeft"), 244, 1440)).toBe(240);
    expect(railWidthAfterKey("left", press("ArrowRight"), 530, 1440)).toBe(540);
    expect(railWidthAfterKey("left", press("Home"), 400, 1440)).toBe(240);
    expect(railWidthAfterKey("right", press("End"), 400, 1440)).toBe(540);
  });

  it("gives the default width back on Enter and ignores other keys", () => {
    expect(railWidthAfterKey("left", press("Enter"), 400, 1440)).toBeNull();
    expect(railWidthAfterKey("left", press("a"), 400, 1440)).toBeUndefined();
  });
});

describe("two presses in a row while the rail still eases", () => {
  it("steps from the width the first press set, not the width drawn so far", () => {
    // The rail is drawn at 320 px; the first press sets 336 and the drawn width has not moved yet.
    const first = railWidthAfterKey(
      "left",
      press("ArrowRight"),
      stepStart(undefined, 320, 1440),
      1440,
    );
    expect(first).toBe(336);
    const second = railWidthAfterKey(
      "left",
      press("ArrowRight"),
      stepStart(first ?? undefined, 322, 1440),
      1440,
    );
    expect(second).toBe(352);
  });

  it("starts from a saved width the narrow window has clamped", () => {
    expect(stepStart(500, 320, 1100)).toBe(370);
  });
});
