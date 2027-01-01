/** The part of the browser's layout reading that tells its pixel scale. */
export type LayoutMetrics = {
  layoutViewport?: { clientWidth: number };
  cssLayoutViewport?: { clientWidth: number };
  visualViewport?: { clientWidth: number };
  /** Its `zoom` is the page zoom of the browser's own window, such as Chrome's 125%. */
  cssVisualViewport?: { clientWidth?: number; zoom?: number };
};

/**
 * The device pixels the browser draws for one point of the page: the screen's
 * scale, which a page laid out at the screen's own scale (`state.screenScale`)
 * keeps, so a screenshot's `clip.scale` is divided by it to give one pixel per
 * point. The visual viewport's two widths are fractional and measure the
 * same window; the layout viewport's css width is rounded up to whole points,
 * so it only serves when the visual one is missing. Those widths are in device
 * pixels and in points; the browser's page zoom is left out, since the
 * window's size is not zoomed either. It is 1 when no width pair is usable,
 * with no zoom applied, since a zoom alone says nothing of the screen.
 */
export function pixelsPerPoint(metrics: LayoutMetrics): number {
  const visual = ratioOf(
    metrics.visualViewport?.clientWidth,
    metrics.cssVisualViewport?.clientWidth,
  );
  const ratio =
    visual ?? ratioOf(metrics.layoutViewport?.clientWidth, metrics.cssLayoutViewport?.clientWidth);
  return ratio === undefined ? 1 : ratio / (metrics.cssVisualViewport?.zoom || 1);
}

/** `pixelsPerPoint` of one reading the first time it is asked, and that answer after. */
export function pixelsPerPointOnce(read: () => Promise<LayoutMetrics>): () => Promise<number> {
  let perPoint: Promise<number> | undefined;
  return () => {
    perPoint ??= read().then(pixelsPerPoint);
    return perPoint;
  };
}

function ratioOf(device: number | undefined, points: number | undefined): number | undefined {
  return device && points ? device / points : undefined;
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
