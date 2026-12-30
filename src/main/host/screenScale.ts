/** The part of the browser's layout reading that tells its pixel scale. */
export type LayoutMetrics = {
  layoutViewport?: { clientWidth: number };
  cssLayoutViewport?: { clientWidth: number };
  /** Its `zoom` is the page zoom of the browser's own window, such as Chrome's 125%. */
  cssVisualViewport?: { zoom?: number };
};

/**
 * The device pixels the browser draws for one point of the page: the screen's
 * scale, which a page laid out at the screen's own scale (`state.screenScale`)
 * keeps, so a screenshot's `clip.scale` is divided by it to give one pixel per
 * point. The deprecated layout viewport is in device pixels and the css one in
 * points; the browser's page zoom is left out, since the window's size is not
 * zoomed either. It is 1 when the browser has told nothing.
 */
export function pixelsPerPoint(metrics: LayoutMetrics): number {
  const device = metrics.layoutViewport?.clientWidth;
  const points = metrics.cssLayoutViewport?.clientWidth;
  return (device && points ? device / points : 1) / (metrics.cssVisualViewport?.zoom || 1);
}

/**
 * A snapshot's boxes in points. A frame from another site is laid out at the
 * screen's scale, so the browser draws its boxes in device pixels, and the
 * limits that read them in points (a key's touching letters, a drawn field's
 * one pixel) would measure twice as much on a 2x screen.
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
