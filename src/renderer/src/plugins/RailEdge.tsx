import * as m from "@shared/i18n/messages.generated";
import type { RailSide } from "@shared/plugins/manifest";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { EDGE_KEY_STEP } from "../app/stage/CardEdges";
import { focusWithRing } from "../design/focus";
import { RAIL_CONTENTS_SELECTOR } from "./railRoom";
import { railStore, useRailLayout } from "./railStore";
import { clampRailWidth, RAIL_MIN_WIDTH, railMaxWidth, railWidthOf } from "./railWidth";

/** Pointer travel that is a click's jitter, not a drag: a double click must not save a width. */
const DRAG_SLOP = 3;

function subscribeResize(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}
const readWidth = () => window.innerWidth;
const staticWidth = () => 1_440;

/**
 * Whether a rail shows anything, by the rule that gives an empty rail no width
 * (design/styles.css): a child that is not hidden. Read from the rail's own
 * element, since each panel decides for itself whether it is drawn, and only
 * its direct children are watched, so nothing a panel's body does is heard.
 */
function useRailShows(side: RailSide): boolean {
  const [shows, setShows] = useState(false);
  useLayoutEffect(() => {
    const rail = document.querySelector<HTMLElement>(`[data-rail="${side}"]`);
    if (!rail) return;
    const read = () => {
      for (const child of rail.children)
        observer.observe(child, { attributes: true, attributeFilter: ["hidden"] });
      setShows(rail.querySelector(RAIL_CONTENTS_SELECTOR) !== null);
    };
    const observer = new MutationObserver(read);
    observer.observe(rail, { childList: true });
    read();
    return () => observer.disconnect();
  }, [side]);
  return shows;
}

/** A rail's edge while it is on screen: its rail shows something, and no card or thread holds the rails aside. */
export function shownRailEdge(side: RailSide): HTMLElement | null {
  const edge = document.querySelector<HTMLElement>(`[data-rail-edge="${side}"]`);
  return edge?.checkVisibility({ visibilityProperty: true }) ? edge : null;
}

function focusRailEdge(side: RailSide): void {
  const edge = shownRailEdge(side);
  if (edge) focusWithRing(edge);
}

export const focusLeftRailEdge = () => focusRailEdge("left");
export const focusRightRailEdge = () => focusRailEdge("right");

/**
 * A rail's inner edge: the window splitter that sets that rail's width by
 * drag or by key (design skill Panel.prompt.md, "Rail width"). It stands
 * beside the rail, not in it, so an empty rail's element stays empty, and is
 * hidden while its rail shows nothing. A drag draws the width
 * under the hand and saves it on release; a double click, or Enter, puts the
 * rail back to its default width.
 */
export function RailEdge({ side }: { side: RailSide }) {
  const windowWidth = useSyncExternalStore(subscribeResize, readWidth, staticWidth);
  const saved = useRailLayout().railWidths?.[side];
  const [dragged, setDragged] = useState<number | null>(null);
  const shows = useRailShows(side);
  const held = useRef<{ pointer: number; x: number; from: number; to: number; moved: boolean }>(
    null,
  );
  const width = dragged ?? railWidthOf(saved, windowWidth);
  // Moving the left rail's edge right widens it; the right rail's, left.
  const grow = side === "left" ? 1 : -1;

  // A width the window cannot show differently saves nothing: in a window
  // too narrow to widen a rail, a key must not overwrite a wider saved share.
  const commit = (from: number, to: number) => {
    // Clamped again: the window may have shrunk under a held pointer.
    if (to !== from) railStore.setRailWidth(side, clampRailWidth(to, windowWidth) / windowWidth);
  };
  const reset = () => {
    if (saved !== undefined) railStore.setRailWidth(side, undefined);
  };
  const letGo = useCallback(() => {
    if (!held.current) return;
    held.current = null;
    document.documentElement.removeAttribute("data-rail-resizing");
    railStore.endRailPreview();
    setDragged(null);
  }, []);
  // The edge leaves with the home view, which can happen under a held pointer.
  useEffect(() => letGo, [letGo]);
  const drop = () => {
    const drag = held.current;
    if (drag?.moved) commit(drag.from, drag.to);
    letGo();
  };

  return (
    <div data-rail-edge-slot={side}>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable window splitter (WAI-ARIA separator with a value), which an <hr> cannot be */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={side === "left" ? m.commandRailsResizeLeft() : m.commandRailsResizeRight()}
        aria-valuemin={RAIL_MIN_WIDTH}
        aria-valuemax={railMaxWidth(windowWidth)}
        aria-valuenow={width}
        tabIndex={0}
        hidden={!shows}
        data-rail-edge={side}
        data-rail-edge-held={dragged === null ? undefined : ""}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          held.current = {
            pointer: event.pointerId,
            x: event.clientX,
            from: width,
            to: width,
            moved: false,
          };
        }}
        onPointerMove={(event) => {
          const drag = held.current;
          if (drag?.pointer !== event.pointerId) return;
          if (!drag.moved && Math.abs(event.clientX - drag.x) < DRAG_SLOP) return;
          drag.moved = true;
          drag.to = clampRailWidth(drag.from + grow * (event.clientX - drag.x), windowWidth);
          document.documentElement.setAttribute("data-rail-resizing", "");
          railStore.previewRailWidth(side, drag.to / windowWidth);
          setDragged(drag.to);
        }}
        onPointerUp={(event) => {
          if (held.current?.pointer === event.pointerId) drop();
        }}
        onPointerCancel={drop}
        onDoubleClick={reset}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          let next: number;
          if (event.key === "ArrowRight") next = width + grow * EDGE_KEY_STEP;
          else if (event.key === "ArrowLeft") next = width - grow * EDGE_KEY_STEP;
          else if (event.key === "Home") next = RAIL_MIN_WIDTH;
          else if (event.key === "End") next = railMaxWidth(windowWidth);
          else if (event.key === "Enter") {
            event.preventDefault();
            if (!event.repeat) reset();
            return;
          } else return;
          event.preventDefault();
          commit(width, clampRailWidth(next, windowWidth));
        }}
      />
    </div>
  );
}
