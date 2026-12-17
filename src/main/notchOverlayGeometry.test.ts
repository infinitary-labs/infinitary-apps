import { describe, expect, it } from "vitest";
import { NOTCH_WIDTH, notchOverlayBounds, WING_WIDTH } from "./notchOverlayGeometry";

/** The captain's ask: counts at the MacBook's notch only; a display without one gets none. */
describe("notchOverlayBounds", () => {
  it("centres the overlay on a 16-inch MacBook Pro's display under its 38-point notch bar", () => {
    const bounds = { x: 0, y: 0, width: 1728, height: 1117 };
    const workArea = { x: 0, y: 38, width: 1728, height: 1079 };
    expect(notchOverlayBounds({ bounds, workArea })).toEqual({
      x: (1728 - (NOTCH_WIDTH + 2 * WING_WIDTH)) / 2,
      y: 0,
      width: NOTCH_WIDTH + 2 * WING_WIDTH,
      height: 38,
    });
  });

  it("uses the camera guides even when full-screen video hides the menu bar", () => {
    const bounds = { x: -1728, y: 0, width: 1728, height: 1117 };
    const camera = { left: 764, right: 764, top: 38 };
    expect(notchOverlayBounds({ bounds, workArea: bounds }, camera)).toEqual({
      x: bounds.x + camera.left - WING_WIDTH,
      y: bounds.y,
      width: bounds.width - camera.left - camera.right + 2 * WING_WIDTH,
      height: camera.top,
    });
  });

  it("gives a MacBook Air's ordinary 25-point menu bar no overlay", () => {
    const bounds = { x: 0, y: 0, width: 1440, height: 900 };
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    expect(notchOverlayBounds({ bounds, workArea })).toBeNull();
  });
});
