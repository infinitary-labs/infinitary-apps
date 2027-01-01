import { describe, expect, it } from "vitest";
import { railMaxWidth, railWidthOf } from "./railWidth";

// Issues #495 and #913 (resizable side rails): a rail runs from 300 px to half of the
// window less 592 px, so the usual 560 px card fits between two rails at their
// widest; the default is a fifth of the window; a saved share follows it.
describe("side rail widths", () => {
  it.each([
    [1_920, 664],
    [1_440, 424],
    [1_280, 344],
    [1_192, 300],
    [900, 300],
  ])("lets a rail in a %i px window widen to %i px", (windowWidth, widest) => {
    expect(railMaxWidth(windowWidth)).toBe(widest);
  });

  it.each([
    ["a fifth by default", undefined, 1_920, 384],
    ["300 px when a fifth is less", undefined, 1_280, 300],
    ["a saved share of this window", 0.25, 1_920, 480],
    ["the same share of a smaller window", 0.25, 1_440, 360],
    ["held at the widest", 0.5, 1_440, 424],
    ["held at 300 px", 0.1, 1_440, 300],
  ])("draws %s", (_name, share, windowWidth, width) => {
    expect(railWidthOf(share, windowWidth)).toBe(width);
  });
});
