import type { FrameController } from "../plugins/frames/frameController";

let stopFollowing: (() => void) | null = null;

/**
 * The card's body is a frame as tall as its document inside the card's own scroller, and the
 * frame hears no pointer past the part that scroller shows. While a drag-selection is held there,
 * the window still hears it: scroll the card toward the pointer and tell the frame where the
 * pointer now is in its document, so the selection grows into the hidden text. Only a position
 * heard past the card's edge counts; one heard back inside is dropped.
 */
export function followSelectionDrag(
  frame: HTMLIFrameElement | null,
  controller?: () => FrameController | null,
): void {
  stopFollowing?.();
  stopFollowing = null;
  const scroller = frame?.closest<HTMLElement>("[data-card-body]");
  if (!frame || !scroller) return;
  let at: { x: number; y: number } | null = null;
  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", stop, true);
    if (stopFollowing === stop) stopFollowing = null;
  };
  const move = (event: PointerEvent) => {
    if (event.buttons !== 1) return stop();
    at = { x: event.clientX, y: event.clientY };
  };
  const step = () => {
    const edge = scroller.getBoundingClientRect();
    const past = !at
      ? 0
      : at.y > edge.bottom
        ? at.y - edge.bottom
        : at.y < edge.top
          ? at.y - edge.top
          : 0;
    if (at && past) {
      scroller.scrollTop += Math.sign(past) * Math.min(40, 4 + Math.abs(past) / 4);
      const box = frame.getBoundingClientRect();
      const scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
      controller?.()?.extendSelection((at.x - box.left) / scale, (at.y - box.top) / scale);
    } else at = null;
    raf = requestAnimationFrame(step);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", stop, true);
  stopFollowing = stop;
  raf = requestAnimationFrame(step);
}
