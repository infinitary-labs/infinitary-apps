import { describe, expect, it } from "vitest";
import { boxesInPoints, pixelsPerPoint } from "./screenScale";

/**
 * Issue 2623: a Chrome page laid out at the screen's own scale draws a frame
 * from another site's boxes in device pixels. The readings are worked
 * examples of a 1280-point window on a screen of 2 pixels to the point; the
 * live readings are chromeEngine.integration.test.ts's.
 */
describe("the pixels the browser draws for a point", () => {
  const screen = {
    layoutViewport: { clientWidth: 2560 },
    cssLayoutViewport: { clientWidth: 1280 },
  };

  it("is the screen's scale", () => {
    expect(pixelsPerPoint(screen)).toBe(2);
  });

  it("leaves a page zoom of the browser's window out, as the window's size is not zoomed", () => {
    // A page zoomed to 125% on that screen draws 2.5 device pixels to a point.
    expect(
      pixelsPerPoint({
        layoutViewport: { clientWidth: 3200 },
        cssLayoutViewport: { clientWidth: 1280 },
        cssVisualViewport: { zoom: 1.25 },
      }),
    ).toBe(2);
  });

  it("uses the visual viewport's fractional widths where the layout one is rounded up", () => {
    // A 1281-point window at 125% page zoom on a 2x screen: 2562 device pixels
    // over 1024.8 points is 2.5 to the point; the layout viewport's whole 1025
    // would give 1.9996 and a picture a pixel short.
    expect(
      pixelsPerPoint({
        visualViewport: { clientWidth: 2562 },
        cssVisualViewport: { clientWidth: 1024.8, zoom: 1.25 },
        layoutViewport: { clientWidth: 2562 },
        cssLayoutViewport: { clientWidth: 1025 },
      }),
    ).toBe(2);
  });

  it("is 1 with only a page zoom, which says nothing of the screen", () => {
    expect(pixelsPerPoint({ cssVisualViewport: { zoom: 1.25 } })).toBe(1);
  });

  it("is 1 when the browser has told nothing", () => {
    expect(pixelsPerPoint({})).toBe(1);
  });
});

describe("a snapshot's boxes", () => {
  // A 360-point frame and its button, as the browser read them at 2 pixels to the point.
  const frame = () => ({
    documents: [
      {
        layout: {
          bounds: [
            [0, 0, 720, 600],
            [229.59375, 44.5, 260.8125, 30],
          ],
        },
      },
    ],
  });

  it("come back in points", () => {
    expect(boxesInPoints(frame(), 2).documents[0]?.layout.bounds).toEqual([
      [0, 0, 360, 300],
      [114.796875, 22.25, 130.40625, 15],
    ]);
  });

  it("stay as they are at one pixel to the point", () => {
    expect(boxesInPoints(frame(), 1)).toEqual(frame());
  });
});
