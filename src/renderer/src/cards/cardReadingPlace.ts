import { useCallback } from "react";

/** In-session reading places, like reply drafts; never saved across a restart. */
const places = new Map<string, number>();

/**
 * Whether someone other than the writer of `written` moved the scroller. A
 * browser cutting an offset short only lowers it, to the new end, so that is no
 * move.
 * The offset is the only sign of a scroll over a sandboxed frame, whose wheel
 * reaches no listener out here.
 */
export function scrolledAway(scroller: HTMLElement, written: number): boolean {
  const top = scroller.scrollTop;
  if (top > written + 1) return true;
  return top < written - 1 && top < scroller.scrollHeight - scroller.clientHeight - 1;
}

/** Every frame the body holds has drawn, and it holds one. */
function framesDrawn(body: HTMLElement): boolean {
  const frames = [...body.querySelectorAll("iframe")];
  return frames.length > 0 && frames.every((frame) => frame.hasAttribute("data-frame-drawn"));
}

/**
 * A remounted card waits for its body to draw before restoring the saved
 * reading place. Only a `shown` copy is where the captain reads: the stage
 * prepares a live card's successor unseen and bare, with less room to
 * scroll, so a prepared or leaving copy saves nothing and its restore stays
 * pending - a restore its final height cuts short is not the captain's place
 * (INF-2043). Showing the copy restores the place again.
 *
 * With `settleOnDraw`, a place the drawn card cannot reach is given up, so a
 * body that grows later does not jump to it. The restore made as the body
 * attaches never settles this way: a promoted copy's shell is sized after it.
 * A body that adds frames one by one must not ask for this, since it is not
 * whole when the first has drawn.
 */
export function useCardReadingPlace(id: string, shown = true, settleOnDraw = false) {
  return useCallback(
    (body: HTMLDivElement | null) => {
      if (!body) return;
      const top = places.get(id) ?? 0;
      let restored = top === 0;
      let written: number | null = null;
      // Asked before every write: the observers can run before the scroll event
      // of the move they would otherwise undo.
      const settled = () => {
        if (shown && !restored && written !== null && scrolledAway(body, written)) restored = true;
        return restored;
      };
      const restore = () => {
        if (settled()) return;
        body.scrollTop = top;
        written = body.scrollTop;
        if (shown && written >= top - 1) restored = true;
      };
      const restoreOnChange = () => {
        restore();
        if (shown && settleOnDraw && framesDrawn(body)) restored = true;
      };
      const keep = () => {
        if (shown && settled()) places.set(id, body.scrollTop);
      };
      // A person who scrolls before the saved place is reachable keeps the place they chose.
      const taken = () => {
        restored = true;
      };
      const resize = new ResizeObserver(restoreOnChange);
      resize.observe(body);
      const changes = new MutationObserver(restoreOnChange);
      changes.observe(body, { childList: true, subtree: true, attributes: true });
      body.addEventListener("scroll", keep, { passive: true });
      body.addEventListener("wheel", taken, { passive: true });
      body.addEventListener("touchmove", taken, { passive: true });
      body.addEventListener("keydown", taken);
      restore();
      return () => {
        keep();
        resize.disconnect();
        changes.disconnect();
        body.removeEventListener("scroll", keep);
        body.removeEventListener("wheel", taken);
        body.removeEventListener("touchmove", taken);
        body.removeEventListener("keydown", taken);
      };
    },
    [id, shown, settleOnDraw],
  );
}

/** A place saved under a namespace is for an entry that is not a live stack card. */
const OWN_PLACE = /^(record|past|conversation):/;

/** A task record's reading place; the stack never retires it. */
export const recordReadingPlaceId = (taskId: string) => `record:${taskId}`;

/** A past card's reading place; the stack never retires it. */
export const pastReadingPlaceId = (cardId: string) => `past:${cardId}`;

/** The record sections the captain left open, per task, for this session only. */
export const recordOpenSections = new Map<string, string[]>();

/** Closing a record or past card ends its visit: reopening starts at the top and compact. */
export function forgetReadingPlace(id: string): void {
  places.delete(id);
  if (id.startsWith("record:")) recordOpenSections.delete(id.slice("record:".length));
}

/** Retire reading places only when their open cards leave the saved stack. */
export function retainCardReadingPlaces(ids: ReadonlySet<string>): void {
  for (const id of places.keys()) if (!OWN_PLACE.test(id) && !ids.has(id)) places.delete(id);
}
