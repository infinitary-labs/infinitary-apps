import { fullPageClip } from "@core/browser/reading";
import { type LayoutMetrics, pixelsPerPoint } from "./screenScale";

type Size = { width: number; height: number };

/**
 * The clip of a screenshot, in document coordinates, so the visible page
 * starts where the page is scrolled to, never at the document's top: a clip at
 * 0,0 of a scrolled page photographs the rows above the view as blank
 * (INF-2375). A whole page starts at the top. Its scale gives one pixel per
 * point on a page laid out at the screen's own scale (`screenScale`). The
 * caller places its target before reading `metrics`, as measuring it may scroll the page.
 */
export function captureClip(input: {
  /** The target's box in the view, or none for a whole page from its top. */
  box: { x: number; y: number; width: number; height: number } | undefined;
  size: Size;
  fullPage: boolean;
  maxHeight: number;
  screenScale: boolean;
  metrics: LayoutMetrics & {
    cssContentSize?: Size;
    cssVisualViewport: { pageX: number; pageY: number };
  };
}) {
  const { box, size, metrics } = input;
  const scale = input.screenScale ? 1 / pixelsPerPoint(metrics) : 1;
  const view = metrics.cssVisualViewport;
  const clip = box
    ? { ...box, x: box.x + view.pageX, y: box.y + view.pageY, scale }
    : { x: 0, y: 0, ...size, scale };
  if (!input.fullPage) return clip;
  const fitted = fullPageClip(size, metrics.cssContentSize ?? size, input.maxHeight);
  return { ...clip, width: fitted.width, height: fitted.height };
}
