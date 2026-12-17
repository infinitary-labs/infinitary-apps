import { describe, expect, it } from "vitest";
import {
  MONITOR_HEIGHT,
  MONITOR_WIDTH,
  NOTCH_WIDTH,
  notchOverlayBounds,
  overlayPlacements,
  WING_WIDTH,
} from "./notchOverlayGeometry";

/** The camera gap belongs only on the built-in screen with a notch. */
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

  it("does not reserve a camera gap for an ordinary 25-point menu bar", () => {
    const bounds = { x: 0, y: 0, width: 1440, height: 900 };
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    expect(notchOverlayBounds({ bounds, workArea })).toBeNull();
  });
});

// A closed MacBook still shows the counts on its monitor, and opening it adds the notch view.
it("places a floating row on the external monitor alone or alongside a notched MacBook", () => {
  const monitor = {
    id: 3,
    internal: false,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 30, width: 2560, height: 1410 },
  };
  const laptop = {
    id: 1,
    internal: true,
    bounds: { x: -1728, y: 0, width: 1728, height: 1117 },
    workArea: { x: -1728, y: 38, width: 1728, height: 1079 },
  };
  const floating = {
    layout: "monitor",
    row: { x: 1280 - MONITOR_WIDTH / 2, y: 6, width: MONITOR_WIDTH, height: MONITOR_HEIGHT },
  };
  const closed = overlayPlacements([monitor]);
  expect([...closed]).toEqual([[monitor.id, floating]]);
  const open = overlayPlacements([monitor, laptop], { left: 764, right: 764, top: 38 });
  expect(open.get(monitor.id)).toEqual(floating);
  expect(open.get(laptop.id)?.layout).toBe("notch");
  const moved = { ...monitor, bounds: { ...monitor.bounds, x: -2560, y: -320 } };
  expect(overlayPlacements([moved]).get(monitor.id)?.row).toMatchObject({
    x: -1280 - MONITOR_WIDTH / 2,
    y: -314,
  });
});
