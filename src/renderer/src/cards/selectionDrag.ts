import type { FrameController } from "../plugins/frames/frameController";

let stopFollowing: (() => void) | null = null;

/**
 * The card's body is a frame as tall as its document inside the card's own scroller, and the
 * frame hears no pointer past the part that scroller shows. While a drag-selection is held there,
 * the window still hears it: scroll the card toward the pointer and tell the frame where the
 * pointer now is in its document, so the selection grows into the hidden text.
 */
export function followSelectionDrag(
  frame: HTMLIFrameElement | null,
  controller?: () => FrameController | null,
): void {
  stopFollowing?.();
  stopFollowing = null;
  const scroller = frame?.closest<HTMLElement>("[data-card-body]");
  if (!frame || !scroller) return;
  let x = 0;
  let y = 0;
  let outside = false;
  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", stop, true);
    if (stopFollowing === stop) stopFollowing = null;
  };
  const move = (event: PointerEvent) => {
    if (event.buttons !== 1) return stop();
    x = event.clientX;
    y = event.clientY;
  };
  const step = () => {
    const edge = scroller.getBoundingClientRect();
    const past = y > edge.bottom ? y - edge.bottom : y < edge.top ? y - edge.top : 0;
    if (past || outside) {
      scroller.scrollTop += Math.sign(past) * Math.min(40, 4 + Math.abs(past) / 4);
      const box = frame.getBoundingClientRect();
      const scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
      controller?.()?.extendSelection((x - box.left) / scale, (y - box.top) / scale);
    }
    outside = past !== 0;
    raf = requestAnimationFrame(step);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", stop, true);
  stopFollowing = stop;
  raf = requestAnimationFrame(step);
}
