import type { ProtocolState } from "./pageProtocol";
import type { ProtocolSend } from "./wheelScroll";

/**
 * The page is laid out at its own size whatever shows it, at one pixel per
 * point, or at the screen's own scale where `state.screenScale` says so.
 * A page pinned to 1 on a 2x screen reads a frame from another site at twice
 * its width and a click on it lands on the page behind. A scale of 0 keeps the
 * screen's, so a screenshot and a still are taken at the reciprocal of
 * `pixelsPerPoint`, and the snapshot boxes of a frame from another site are
 * read back in points (`boxesInPoints`). The watched stream and the stream's
 * pictures on Windows and Linux are sized by the stream's own limit, which
 * `screencast` sets to the page's size.
 */
export function layOut(
  send: ProtocolSend,
  state: Pick<ProtocolState, "size" | "screenScale">,
): Promise<unknown> {
  return send("Emulation.setDeviceMetricsOverride", {
    width: state.size.width,
    height: state.size.height,
    deviceScaleFactor: state.screenScale ? 0 : 1,
    mobile: false,
  });
}

/** The part of the browser's layout reading that tells its pixel scale. */
export type LayoutMetrics = {
  layoutViewport?: { clientWidth: number };
  cssLayoutViewport?: { clientWidth: number };
  /** Its `zoom` is the page zoom of the browser's own window, such as Chrome's 125%. */
  cssVisualViewport?: { zoom?: number };
};

/**
 * The screen's own scale: the device pixels the browser draws for one point
 * of the page, the unit a screenshot's `clip.scale` multiplies and a frame
 * from another site's snapshot boxes are in (`boxesInPoints`). The deprecated
 * layout viewport is in device pixels, the css one in points; the browser's page zoom is left
 * out, since the window's size is not zoomed either. It answers the screen's
 * scale even for a page that `layOut` pins to 1, so callers ask only where
 * `state.screenScale` is set, and when a picture is taken, since a page being
 * prepared has no answer yet.
 */
export function pixelsPerPoint(metrics: LayoutMetrics): number {
  const device = metrics.layoutViewport?.clientWidth;
  const points = metrics.cssLayoutViewport?.clientWidth;
  return (device && points ? device / points : 1) / (metrics.cssVisualViewport?.zoom || 1);
}

/** `pixelsPerPoint` read from the page just now, or 1 where `state.screenScale` is not set. */
export async function screenRatio(
  send: ProtocolSend,
  state: Pick<ProtocolState, "screenScale">,
): Promise<number> {
  return state.screenScale ? pixelsPerPoint(await send<LayoutMetrics>("Page.getLayoutMetrics")) : 1;
}

/**
 * A snapshot's boxes in points. The browser draws them in device pixels, so
 * on a 2x screen the limits that read them in points (a key's touching
 * letters, a drawn field's one pixel) would measure twice as much.
 */
export function boxesInPoints<T extends { documents?: { layout?: { bounds?: number[][] } }[] }>(
  snapshot: T,
  perPoint: number,
): T {
  if (perPoint === 1) return snapshot;
  for (const document of snapshot.documents ?? []) {
    const bounds = document.layout?.bounds;
    if (bounds)
      document.layout = {
        ...document.layout,
        bounds: bounds.map((box) => box.map((n) => n / perPoint)),
      };
  }
  return snapshot;
}
