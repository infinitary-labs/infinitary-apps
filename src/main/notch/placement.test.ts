import { describe, expect, it } from "vitest";
import {
  coversDisplay,
  type DisplayFacts,
  macMenuBarHidden,
  POP_WIDTH,
  placeGlance,
} from "./placement";

// A 16-inch MacBook Pro's built-in display in points: 1728 x 1117, a 38-point menu bar,
// camera housing 200 points wide, so 764 points of menu bar free on each side.
const notched: DisplayFacts = {
  id: 1,
  internal: true,
  bounds: { x: 0, y: 0, width: 1728, height: 1117 },
  workArea: { x: 0, y: 38, width: 1728, height: 1079 },
};
const camera = { left: 764, right: 764, top: 38 };
// A 27-inch external display to its right with a 24-point menu bar.
const external: DisplayFacts = {
  id: 2,
  internal: false,
  bounds: { x: 1728, y: 0, width: 2560, height: 1440 },
  workArea: { x: 1728, y: 24, width: 2560, height: 1416 },
};

describe("where the glance sits (INF plan point 2)", () => {
  it("puts a 44-point left wing and a 36-point right wing, clear of the hidden-items arrow, beside the camera housing on a notched display", () => {
    const placement = placeGlance([notched], "darwin", camera).get(1);
    expect(placement?.layout).toBe("notch");
    expect(placement?.bar).toEqual({ x: 764 - 44, y: 0, width: 200 + 44 + 36, height: 38 });
  });

  // Measured on a notched MacBook running macOS 27 (INA-20's captures): with the glance off the
  // hidden-items arrow's glyph starts 40.5 points past the housing's right edge.
  it("ends the right wing before the hidden-items arrow's first chevron", () => {
    const bar = placeGlance([notched], "darwin", camera).get(1)?.bar;
    const housingRight = notched.bounds.x + notched.bounds.width - camera.right;
    expect((bar?.x ?? 0) + (bar?.width ?? 0) - housingRight).toBeLessThan(40.5);
  });

  it("hangs a 120-point island as tall as the menu bar on a Mac display without a camera", () => {
    const placement = placeGlance([external], "darwin", camera).get(2);
    expect(placement?.layout).toBe("island");
    expect(placement?.bar).toEqual({ x: 1728 + (2560 - 120) / 2, y: 0, width: 120, height: 24 });
  });

  it("gives the built-in display an island when AppKit gave no guides", () => {
    const placement = placeGlance([notched], "darwin").get(1);
    expect(placement?.layout).toBe("island");
    expect(placement?.bar).toEqual({ x: (1728 - 120) / 2, y: 0, width: 120, height: 38 });
  });

  it("puts a 120 x 28 island 6 pixels below the top on Windows, on every display", () => {
    const placements = placeGlance([notched, external], "win32");
    expect(placements.get(1)?.bar).toEqual({ x: (1728 - 120) / 2, y: 6, width: 120, height: 28 });
    expect(placements.get(2)?.bar).toEqual({
      x: 1728 + (2560 - 120) / 2,
      y: 6,
      width: 120,
      height: 28,
    });
  });

  it("keeps the whole window as wide as the pop, ending where the notch bar ends, with room below", () => {
    const { bar, window } = placeGlance([notched], "darwin", camera).get(1) ?? {};
    expect(window?.width).toBe(POP_WIDTH);
    expect((window?.x ?? 0) + POP_WIDTH).toBe((bar?.x ?? 0) + (bar?.width ?? 0));
    expect(window?.y).toBe(0);
    expect(window?.height).toBeGreaterThan(bar?.height ?? 0);
  });

  // The housing as measured on INA-20's notched MacBook (about 180 points), narrower than the 200-point stand-in:
  // the bar is then narrower than the pop, which is the case that pushed the open list over the arrow.
  it("keeps the expanded window clear of the hidden-items arrow on the measured housing", () => {
    const measured = { left: 774, right: 774, top: 38 };
    const window = placeGlance([notched], "darwin", measured).get(1)?.window;
    const housingRight = notched.bounds.width - measured.right;
    expect((window?.x ?? 0) + (window?.width ?? 0) - housingRight).toBeLessThan(40.5);
  });

  it("leaves one placement per display", () => {
    expect([...placeGlance([notched, external], "darwin", camera).keys()]).toEqual([1, 2]);
  });
});

describe("a Mac display with no menu bar (INF plan point 7)", () => {
  it("is covered when the work area takes the menu bar's strip back", () => {
    expect(macMenuBarHidden({ ...notched, workArea: { ...notched.workArea, y: 0 } })).toBe(true);
  });

  it("is not covered while the menu bar shows", () => {
    expect(macMenuBarHidden(notched)).toBe(false);
  });
});

describe("a full-screen program and the display it covers (INF plan point 7: only the affected display)", () => {
  const first = { x: 0, y: 0, width: 1920, height: 1080 };
  const secondDisplay = { x: 1920, y: 0, width: 1920, height: 1080 };

  it("covers the display it fills, and not its neighbour", () => {
    expect(coversDisplay(first, first)).toBe(true);
    expect(coversDisplay(first, secondDisplay)).toBe(false);
  });

  it("covers a display that a larger window spans", () => {
    expect(coversDisplay({ x: -8, y: -8, width: 1936, height: 1096 }, first)).toBe(true);
  });

  it("does not cover for a window that stops short of the taskbar", () => {
    expect(coversDisplay({ x: 0, y: 0, width: 1920, height: 1040 }, first)).toBe(false);
  });
});
