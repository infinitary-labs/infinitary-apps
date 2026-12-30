/**
 * Where the glance sits on each display (docs/glance.md, "Placement"): a wing
 * beside each side of the camera housing (LEFT_WING_WIDTH, RIGHT_WING_WIDTH) on a notched Mac
 * display, a 120-point island as tall as the menu bar on any other Mac
 * display, and a 120 x 28 island 6 pixels below the top on a Windows PC.
 */
export const LEFT_WING_WIDTH = 44;
/**
 * The right wing stops short of where macOS 27 draws the menu bar's hidden-items arrow, which starts
 * about 40 points past the housing: measured on a notched MacBook, the arrow's glyph spans 40.5 to
 * 52.5 points from the housing's edge, and a 44-point wing covered its left chevron.
 */
export const RIGHT_WING_WIDTH = 36;
export const ISLAND_WIDTH = 120;
export const WINDOWS_ISLAND_HEIGHT = 28;
export const WINDOWS_ISLAND_GAP = 6;
/** The pop's width, and so the open list's: the window is never narrower. */
export const POP_WIDTH = 288;
/** Room below the counts for the list (four cards, three tasks, their headings) or the pop. */
export const DROP_HEIGHT = 300;
/** A menu bar's height when the display reports none and has no camera. */
const MENU_BAR_FALLBACK = 24;

export type Rect = { x: number; y: number; width: number; height: number };
/** AppKit's camera guides: the free width left and right of the housing, and the top inset. */
export type Camera = { left: number; right: number; top: number };
export type DisplayFacts = { id: number; internal: boolean; bounds: Rect; workArea: Rect };

export type Placement = {
  layout: "notch" | "island";
  /** The counts' row: always drawn, as wide and tall as the resting shape. */
  bar: Rect;
  /** The whole transparent window: the bar and the room below it for the list and the pop. */
  window: Rect;
};

/**
 * The window around a bar: centered on it, or, with `rightEdge`, ending where the bar ends so that nothing the
 * glance draws or catches reaches past it (the notched Mac's arrow lies just beyond the right wing).
 */
function around(bar: Rect, rightEdge = false): Placement {
  const width = Math.max(bar.width, POP_WIDTH);
  return {
    layout: "island",
    bar,
    window: {
      x: rightEdge ? bar.x + bar.width - width : bar.x + Math.round((bar.width - width) / 2),
      y: bar.y,
      width,
      height: bar.height + DROP_HEIGHT,
    },
  };
}

/**
 * One placement per display. `camera` is the built-in display's guides, when
 * AppKit gave them; a display without a camera never gets wings.
 */
export function placeGlance(
  displays: readonly DisplayFacts[],
  platform: "darwin" | "win32",
  camera?: Camera,
): Map<number, Placement> {
  const placements = new Map<number, Placement>();
  for (const { id, internal, bounds, workArea } of displays) {
    if (platform === "win32") {
      placements.set(
        id,
        around({
          x: bounds.x + Math.round((bounds.width - ISLAND_WIDTH) / 2),
          y: bounds.y + WINDOWS_ISLAND_GAP,
          width: ISLAND_WIDTH,
          height: WINDOWS_ISLAND_HEIGHT,
        }),
      );
      continue;
    }
    const housing = camera ? bounds.width - camera.left - camera.right : 0;
    if (internal && camera && camera.top > 0 && housing > 0) {
      const bar = {
        x: bounds.x + camera.left - LEFT_WING_WIDTH,
        y: bounds.y,
        width: housing + LEFT_WING_WIDTH + RIGHT_WING_WIDTH,
        height: camera.top,
      };
      placements.set(id, { ...around(bar, true), layout: "notch" });
      continue;
    }
    const menuBar = workArea.y - bounds.y;
    placements.set(
      id,
      around({
        x: bounds.x + Math.round((bounds.width - ISLAND_WIDTH) / 2),
        y: bounds.y,
        width: ISLAND_WIDTH,
        height: menuBar > 0 ? menuBar : MENU_BAR_FALLBACK,
      }),
    );
  }
  return placements;
}

/**
 * Whether this Mac display shows no menu bar now: a full-screen app, or the
 * menu bar set to hide. Electron's work area gives up the menu bar's strip then,
 * except on a notched display, where macOS keeps that strip in full screen: the
 * system's menu bar agent covering the strip (`shielded`, ../macMenuBarShield.ts,
 * asked only when the work area does not already say it) says it for both.
 */
export function macMenuBarHidden(
  display: Pick<DisplayFacts, "bounds" | "workArea">,
  shielded: () => boolean = () => false,
): boolean {
  return display.workArea.y - display.bounds.y <= 0 || shielded();
}

/**
 * Whether a full-screen program's rectangle fills this display's, both in
 * screen pixels (a Windows PC's work in pixels, a display's bounds in points
 * until `screen.dipToScreenRect` converts them). A program on another display, or
 * a window that only fills part of this one, does not cover it.
 */
export function coversDisplay(
  program: Rect,
  display: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    program.x <= display.x &&
    program.y <= display.y &&
    program.x + program.width >= display.x + display.width &&
    program.y + program.height >= display.y + display.height
  );
}
