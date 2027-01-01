import type { FrameController } from "../plugins/frames/frameController";

type Point = { x: number; y: number };

let current: {
  frame: HTMLIFrameElement;
  update: (point?: Point) => void;
  stop: () => void;
} | null = null;

/**
 * The card's body is a frame as tall as its document inside the card's own scroller. While a
 * mouse drag-selection is held past the part that scroller shows, Chromium keeps sending
 * `pointermove` to the frame where the drag began (and other drivers may send it to the window).
 * Accept either source, scroll the card toward the pointer while it stays past the scroller's
 * edge, and tell the frame where the pointer now is in its document so the selection grows into
 * the hidden text.
 */
export function followSelectionDrag(
  frame: HTMLIFrameElement | null,
  controller?: () => FrameController | null,
  point?: Point,
): void {
  if (current && current.frame === frame) {
    current.update(point);
    return;
  }
  current?.stop();
  const scroller = frame?.closest<HTMLElement>("[data-card-body]");
  if (!frame || !scroller) return;
  let at: Point | null = null;
  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", stop, true);
    if (current?.stop === stop) current = null;
  };
  const move = (event: PointerEvent) => {
    if (event.buttons !== 1) return stop();
    at = { x: event.clientX, y: event.clientY };
  };
  const update = (framePoint?: Point) => {
    if (!framePoint) {
      at = null;
      return;
    }
    const box = frame.getBoundingClientRect();
    const scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
    const next = { x: box.left + framePoint.x * scale, y: box.top + framePoint.y * scale };
    const edge = scroller.getBoundingClientRect();
    at = next.y > edge.bottom || next.y < edge.top ? next : null;
  };
  const step = () => {
    if (at) {
      const edge = scroller.getBoundingClientRect();
      const past = at.y > edge.bottom ? at.y - edge.bottom : at.y < edge.top ? at.y - edge.top : 0;
      if (past) {
        scroller.scrollTop += Math.sign(past) * Math.min(40, 4 + Math.abs(past) / 4);
        const box = frame.getBoundingClientRect();
        const scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
        controller?.()?.extendSelection((at.x - box.left) / scale, (at.y - box.top) / scale);
      } else at = null;
    }
    raf = requestAnimationFrame(step);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", stop, true);
  current = { frame, update, stop };
  update(point);
  raf = requestAnimationFrame(step);
}
