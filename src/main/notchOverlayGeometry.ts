export const NOTCH_WIDTH = 200;
export const WING_WIDTH = 64;

/** Scale only the controls. AppKit's physical cutout and the hit areas beside it stay distinct. */
export function wingWidth(percent: number): number {
  return Math.round((WING_WIDTH * percent) / 100);
}
export const DETAIL_HEIGHT = 34;

export type Rect = { x: number; y: number; width: number; height: number };
export type Camera = { left: number; right: number; top: number };

/** The camera row alone. The hover line occupies the next row, never the camera's safe area. */
export function notchOverlayBounds(
  display: { bounds: Rect; workArea: Rect },
  camera?: Camera,
  percent = 100,
): Rect | null {
  const side = wingWidth(percent);
  const { bounds, workArea } = display;
  // Without AppKit's guides, use the built-in screen's tall menu bar and a conservative gap.
  const height = camera?.top ?? workArea.y - bounds.y;
  const left = camera?.left ?? Math.round((bounds.width - NOTCH_WIDTH) / 2);
  const right = camera?.right ?? bounds.width - left - NOTCH_WIDTH;
  const width = bounds.width - left - right;
  if ((!camera && height < 32) || height <= 0 || left < side || right < side || width <= 0)
    return null;
  return { x: bounds.x + left - side, y: bounds.y, width: width + 2 * side, height };
}

export const MONITOR_WIDTH = 288;
export const MONITOR_HEIGHT = 32;
export type OverlayPlacement = { layout: "notch" | "monitor"; row: Rect };

/** The full transparent window has room for the detail line. The folded pill is only as wide as its visible counts. */
export function overlayPlacements(
  displays: readonly { id: number; internal: boolean; bounds: Rect; workArea: Rect }[],
  camera?: Camera,
  percent = 100,
): Map<number, OverlayPlacement> {
  const monitorWidth = Math.round((MONITOR_WIDTH * percent) / 100);
  const placements = new Map<number, OverlayPlacement>();
  for (const display of displays) {
    const { id, bounds } = display;
    const row = display.internal ? notchOverlayBounds(display, camera, percent) : null;
    if (row) placements.set(id, { layout: "notch", row });
    else
      placements.set(id, {
        layout: "monitor",
        row: {
          x: bounds.x + Math.round((bounds.width - monitorWidth) / 2),
          y: bounds.y + 6,
          width: monitorWidth,
          height: MONITOR_HEIGHT,
        },
      });
  }
  return placements;
}
