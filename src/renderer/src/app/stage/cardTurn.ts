import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { motionEase, motionToken } from "../../design/motion";

/** How far away the eye stands from the turning card, px. */
const EYE = 1200;
const at = (degrees: number) => `perspective(${EYE}px) rotateY(${degrees}deg)`;

/**
 * Turns a phone's card over about its upright axis when `back` changes, over
 * `--dur-med`; with reduced motion a cut. One surface turns: `drawn` says which
 * side it draws, which changes while the card stands edge-on and nothing of it
 * is seen. The side it turns to takes the focus and the keys at once.
 */
export function useCardTurn(
  entryId: string,
  back: boolean,
  surface: RefObject<HTMLElement | null>,
): boolean {
  const [side, setSide] = useState({ entryId, back });
  const turning = useRef<Animation | null>(null);
  const facing = useRef({ entryId, back });
  // Another entry in this place is drawn on its own side, never turned to it.
  const drawn = side.entryId === entryId ? side.back : back;
  useLayoutEffect(() => {
    const was = facing.current;
    facing.current = { entryId, back };
    if (was.entryId !== entryId) {
      turning.current?.cancel();
      turning.current = null;
      setSide({ entryId, back });
      return;
    }
    if (was.back === back) return;
    const el = surface.current;
    if (drawn === back) {
      // Turned again before the other side was drawn: the same turn runs back.
      turning.current?.reverse();
      return;
    }
    // Turned again while the side just drawn still swings in: the turn leaves from where that stands.
    const swung = turning.current?.effect?.getComputedTiming().progress ?? 1;
    turning.current?.cancel();
    turning.current = null;
    const half = el ? motionToken(el, "--dur-med") / 2 : 0;
    if (!el || half <= 0) {
      setSide({ entryId, back });
      return;
    }
    const edge = back ? -90 : 90;
    const away = el.animate([{ transform: at(edge * (1 - swung)) }, { transform: at(edge) }], {
      duration: half * swung,
      easing: "ease-in",
      fill: "forwards",
    });
    turning.current = away;
    away.onfinish = () => {
      if (turning.current !== away) return;
      if (facing.current.back === back) {
        flushSync(() => setSide({ entryId, back }));
        turning.current = el.animate([{ transform: at(-edge) }, { transform: at(0) }], {
          duration: half,
          easing: motionEase(el),
        });
      } else turning.current = null;
      away.cancel();
    };
  }, [entryId, back, drawn, surface]);
  useLayoutEffect(
    () => () => {
      turning.current?.cancel();
      turning.current = null;
    },
    [],
  );
  return drawn;
}
