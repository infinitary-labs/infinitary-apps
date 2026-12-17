/**
 * Where the notch overlay sits. Electron reports no notch size, so the width
 * is an estimate of the 14- and 16-inch MacBook Pros' notch; the menu bar's
 * height, which the notch fills, is read from the display. A display whose
 * menu bar is the ordinary height has no notch and gets no overlay.
 */
export const NOTCH_WIDTH = 200;
export const WING_WIDTH = 64;
/** An ordinary menu bar is 24 to 30 points, a scaled external display's included; the notch's is 32 or more. */
const NOTCH_MENU_BAR = 32;

export type Rect = { x: number; y: number; width: number; height: number };

export function notchOverlayBounds(display: { bounds: Rect; workArea: Rect }): Rect | null {
  const height = display.workArea.y - display.bounds.y;
  if (height < NOTCH_MENU_BAR) return null;
  const width = NOTCH_WIDTH + 2 * WING_WIDTH;
  return {
    x: Math.round(display.bounds.x + (display.bounds.width - width) / 2),
    y: display.bounds.y,
    width,
    height,
  };
}
