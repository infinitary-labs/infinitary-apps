import { flushSync } from "react-dom";
import { useShellStore } from "./store";

/** Turns a card whose back shows to its face at once, for what reads or marks its body next. */
export function showCardFace(entryId: string | undefined): void {
  const { cardSides, turnCard } = useShellStore.getState();
  if (entryId && cardSides[entryId]?.back) flushSync(() => turnCard(entryId, false));
}

/**
 * Reads places on a card as they stand once it is flat. A card turning over is
 * drawn narrowed, down to nothing edge-on, and every part of it with it.
 */
export function readFlat<T>(part: HTMLElement, read: () => T): T {
  const surface = part.closest("[data-card-surface]");
  const turns = (surface?.getAnimations() ?? []).flatMap((each) =>
    each.effect instanceof KeyframeEffect && !(each instanceof CSSTransition) ? [each.effect] : [],
  );
  for (const turn of turns) turn.target = null;
  try {
    return read();
  } finally {
    for (const turn of turns) turn.target = surface;
  }
}
