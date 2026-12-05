import { RAIL_WIDTHS } from "@core/connection/cardCompatibility";
import { layoutSchema } from "@shared/preferences";
import { describe, expect, it } from "vitest";
import { railWidthsFor } from "./railWidthsFor";

/**
 * Intent: a layout save carrying a dragged rail width must not make a home
 * built without the change refuse the whole layout (review of the rail
 * widths: a window beside an older home lost every panel save after a drag).
 */
const LAYOUT = {
  collapsedPanels: { activity: true },
  hiddenPanels: {},
  placements: {},
  railWidths: { left: 420 },
};

describe("a window sends rail widths only to a home that lists them", () => {
  it("keeps them for a home with the change", () => {
    const args = [LAYOUT];
    expect(railWidthsFor("inf:settings:layout:set", args, [RAIL_WIDTHS])).toBe(args);
  });

  it("leaves them out for an older home, which reads the layout strictly, and keeps the rest", () => {
    const [sent] = railWidthsFor("inf:settings:layout:set", [LAYOUT], []);
    expect(sent).not.toHaveProperty("railWidths");
    expect(sent).toMatchObject({ collapsedPanels: { activity: true } });
    expect(layoutSchema.omit({ railWidths: true }).safeParse(sent).success).toBe(true);
  });

  it("leaves other requests alone", () => {
    const args = [LAYOUT];
    expect(railWidthsFor("inf:settings:appearance:set", args, [])).toBe(args);
  });
});
