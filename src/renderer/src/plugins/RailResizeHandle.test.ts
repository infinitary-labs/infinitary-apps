import { describe, expect, it } from "vitest";
import { railWidthAfterKey } from "./RailResizeHandle";

/**
 * The captain's scope: drag the inner edge of a rail to set its width, with
 * keyboard access. Each width below is worked out by hand from a 1440 px
 * window (most a rail may take: 40% = 576 px) and a rail at 320 px.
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

  it("stops at the narrowest and at 40% of the window", () => {
    expect(railWidthAfterKey("left", press("ArrowLeft"), 244, 1440)).toBe(240);
    expect(railWidthAfterKey("left", press("ArrowRight"), 570, 1440)).toBe(576);
    expect(railWidthAfterKey("left", press("Home"), 400, 1440)).toBe(240);
    expect(railWidthAfterKey("right", press("End"), 400, 1440)).toBe(576);
  });

  it("gives the default width back on Enter and ignores other keys", () => {
    expect(railWidthAfterKey("left", press("Enter"), 400, 1440)).toBeNull();
    expect(railWidthAfterKey("left", press("a"), 400, 1440)).toBeUndefined();
  });
});
