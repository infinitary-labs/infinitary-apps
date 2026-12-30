import { describe, expect, it } from "vitest";
import { captureClip } from "./captureClip";

/**
 * Issue 2623: a page laid out at the screen's own scale is photographed at
 * the reciprocal of its scale, so a picture keeps one pixel per point. The
 * readings are worked examples of a 1280x800 window on a 2x screen.
 */
describe("a screenshot's clip", () => {
  const size = { width: 1280, height: 800 };
  const metrics = {
    visualViewport: { clientWidth: 2560 },
    cssVisualViewport: { clientWidth: 1280, pageX: 0, pageY: 300 },
    cssContentSize: { width: 1280, height: 2000 },
  };
  const base = { size, fullPage: false, maxHeight: 8000, metrics };

  it("starts where the page is scrolled to, at half a device pixel to the point on a 2x screen", () => {
    expect(
      captureClip({ ...base, box: { x: 10, y: 20, width: 100, height: 40 }, screenScale: true }),
    ).toEqual({ x: 10, y: 320, width: 100, height: 40, scale: 0.5 });
  });

  it("keeps a scale of 1 on a page pinned to one pixel per point", () => {
    expect(captureClip({ ...base, box: undefined, fullPage: true, screenScale: false })).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 2000,
      scale: 1,
    });
  });
});
