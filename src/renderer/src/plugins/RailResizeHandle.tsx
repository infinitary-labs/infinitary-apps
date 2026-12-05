import * as m from "@shared/i18n/messages.generated";
import type { RailSide } from "@shared/plugins/manifest";
import {
  clampRailWidth,
  RAIL_NARROWEST,
  RAIL_WIDTH_STEP,
  RAIL_WIDTH_STEP_LARGE,
  widestRail,
} from "@shared/preferences";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { railStore, useRailWidth } from "./railStore";

/**
 * Writes a rail's saved width where the stylesheet reads it
 * (`--rail-saved-left|right`, design/styles.css). Nothing is written for the
 * default width, so the stylesheet's own default applies.
 */
export function useRailWidthStyle(side: RailSide): void {
  const saved = useRailWidth(side);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const name = `--rail-saved-${side}`;
    if (saved === undefined) root.style.removeProperty(name);
    else root.style.setProperty(name, `${saved}px`);
    return () => {
      root.style.removeProperty(name);
    };
  }, [saved, side]);
}

/**
 * The width a key step starts from: the width the rail is heading to, not
 * the one it is drawn at, because the rail eases to a new width and a second
 * press during the ease would otherwise start from a stale one. With no saved
 * width, the default one has no number to read (`--rail-width` is a
 * `max()` of lengths), so a press just after Enter or a double-click steps
 * from the width drawn then, which may still be easing back.
 */
export function stepStart(saved: number | undefined, drawn: number, windowWidth: number): number {
  return saved === undefined ? drawn : clampRailWidth(saved, windowWidth);
}

/**
 * What a key does to a rail's width: a width in px, null for the default
 * width, or undefined when the key is none of the handle's. The rails keep
 * their physical sides in a right-to-left language, so the arrows are
 * physical too: Right widens the left rail, Left widens the right one.
 */
export function railWidthAfterKey(
  side: RailSide,
  press: { key: string; shiftKey: boolean },
  width: number,
  windowWidth: number,
): number | null | undefined {
  const step = press.shiftKey ? RAIL_WIDTH_STEP_LARGE : RAIL_WIDTH_STEP;
  const widens = side === "left" ? "ArrowRight" : "ArrowLeft";
  const narrows = side === "left" ? "ArrowLeft" : "ArrowRight";
  if (press.key === widens) return clampRailWidth(width + step, windowWidth);
  if (press.key === narrows) return clampRailWidth(width - step, windowWidth);
  if (press.key === "Home") return RAIL_NARROWEST;
  if (press.key === "End") return clampRailWidth(windowWidth, windowWidth);
  if (press.key === "Enter") return null;
  return undefined;
}

/**
 * The rail's inner edge as a separator a person drags, or reaches with Tab
 * and steps with the arrow keys (docs/ui-plugins.md, D5). Enter, or a
 * double-click, gives the rail its default width back.
 */
export function RailResizeHandle({ side }: { side: RailSide }) {
  const handle = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  /** How far the pointer grabbed the edge from the rail's own edge, so the edge stays under it. */
  const grabbed = useRef(0);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const rail = handle.current?.parentElement;
    if (!rail) return;
    const read = () => setWidth(Math.round(rail.getBoundingClientRect().width));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(rail);
    return () => observer.disconnect();
  }, []);

  // The widest a rail may be follows the window, which can change with the rail's width unchanged.
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  useEffect(() => {
    const read = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  const set = (next: number, save: boolean) =>
    railStore.setRailWidth(side, clampRailWidth(next, window.innerWidth), save);

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rail = handle.current?.parentElement;
    if (!dragging.current || !rail) return;
    const box = rail.getBoundingClientRect();
    set(
      (side === "left" ? event.clientX - box.left : box.right - event.clientX) + grabbed.current,
      false,
    );
  };
  const end = () => {
    if (!dragging.current) return;
    dragging.current = false;
    document.documentElement.removeAttribute("data-rail-resizing");
    railStore.saveRailWidths();
  };
  useEffect(
    () => () => {
      document.documentElement.removeAttribute("data-rail-resizing");
    },
    [],
  );

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = railWidthAfterKey(
      side,
      event,
      stepStart(railStore.railWidth(side), width, window.innerWidth),
      window.innerWidth,
    );
    if (next === undefined) return;
    railStore.setRailWidth(side, next);
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable, draggable separator is not an <hr>
    <div
      ref={handle}
      data-rail-resize={side}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? m.panelRailResizeLeft() : m.panelRailResizeRight()}
      aria-valuemin={RAIL_NARROWEST}
      aria-valuemax={widestRail(windowWidth)}
      aria-valuenow={width}
      // i18n-exempt: not shown (key names)
      aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End Enter"
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        if (box)
          grabbed.current = side === "left" ? box.right - event.clientX : event.clientX - box.left;
        dragging.current = true;
        document.documentElement.setAttribute("data-rail-resizing", "");
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => railStore.setRailWidth(side, null)}
      onKeyDown={onKeyDown}
    />
  );
}
