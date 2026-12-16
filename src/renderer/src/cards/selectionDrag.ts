import type { FrameController } from "../plugins/frames/frameController";

let current: { frame: HTMLIFrameElement; forget: () => void; stop: () => void } | null = null;

/**
 * The card's body is a frame as tall as its document inside the card's own scroller, and the
 * frame hears no pointer past the part that scroller shows. While a drag-selection is held there,
 * the window still hears it: scroll the card toward the pointer and tell the frame where the
 * pointer now is in its document, so the selection grows into the hidden text.
 *
 * The window does not always hear a move while the pointer is over the frame, so a position
 * counts only until the frame says the drag is back over it (it repeats the drag's start then).
 */
export function followSelectionDrag(
  frame: HTMLIFrameElement | null,
  controller?: () => FrameController | null,
): void {
  if (current && current.frame === frame) {
    current.forget();
    return;
  }
  current?.stop();
  const scroller = frame?.closest<HTMLElement>("[data-card-body]");
  if (!frame || !scroller) return;
  let at: { x: number; y: number } | null = null;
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
  current = {
    frame,
    forget: () => {
      at = null;
    },
    stop,
  };
  raf = requestAnimationFrame(step);
}
