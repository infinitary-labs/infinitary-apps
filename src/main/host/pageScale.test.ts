import { describe, expect, it } from "vitest";
import reading from "../../../tests/fixtures/typed-names/reading.json";
import { hostNodes } from "../../../tests/helpers/typedNamesPage";
import { boxesInPoints, pixelsPerPoint } from "./pageScale";

/**
 * How a Chrome page on a screen of more than one pixel to the point reads
 * its layout. The metrics are worked examples of a 1280-point window on a
 * screen of 2 pixels to the point; the page the nodes are read from is
 * tests/fixtures/typed-names/reading.json. The live readings are
 * chromeEngine.scale.integration.test.ts's.
 */

describe("the pixels the browser draws for a point", () => {
  const screen = {
    layoutViewport: { clientWidth: 2560 },
    cssLayoutViewport: { clientWidth: 1280 },
  };

  it("is the screen's scale for a screenshot's clip", () => {
    expect(pixelsPerPoint(screen)).toBe(2);
  });

  it("leaves a page zoom of the browser's window out, as the window's size is not zoomed", () => {
    // A page zoomed to 125% on that screen draws 2.5 device pixels to a point.
    const zoomed = {
      layoutViewport: { clientWidth: 3200 },
      cssLayoutViewport: { clientWidth: 1280 },
      cssVisualViewport: { zoom: 1.25 },
    };
    expect(pixelsPerPoint(zoomed)).toBe(2);
  });

  it("is 1 when the browser has told nothing", () => {
    expect(pixelsPerPoint({})).toBe(1);
  });
});

describe("a snapshot's boxes", () => {
  // A 360-point pop-up's frame and its button, as the browser read them at 2 pixels to the point.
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

  it("come back in points, so a one-pixel limit means one point", () => {
    expect(boxesInPoints(frame(), 2).documents[0]?.layout.bounds).toEqual([
      [0, 0, 360, 300],
      [114.796875, 22.25, 130.40625, 15],
    ]);
  });

  it("stay as they are at one pixel to the point", () => {
    expect(boxesInPoints(frame(), 1)).toEqual(frame());
  });
});

describe("the host's reading of a frame from another site on a screen of 2 pixels to the point", () => {
  const scaled = (scale: number) => {
    const copy = JSON.parse(JSON.stringify(reading));
    for (const document of copy.snapshot.documents) {
      document.layout.bounds = document.layout.bounds.map((box: number[]) =>
        box.map((n) => n * scale),
      );
    }
    return copy;
  };

  it("reads a frame from another site's boxes, drawn in device pixels, as the points they were", async () => {
    const inPoints = await hostNodes(scaled(1), { framed: true });
    expect(await hostNodes(scaled(2), { framed: true, screenScale: 2 })).toEqual(inPoints);
  });
});
