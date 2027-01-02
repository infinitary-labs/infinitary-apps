import { createContext, type ReactNode, useContext, useRef } from "react";

/** Around a side of a phone's card: the card turns from it, and does not stand edge-on yet (`useCardTurn`). */
export const CardTurnsAway = createContext(false);

/**
 * `now`, but on the side a card turns from what it last drew there, so
 * nothing on it changes before the card stands edge-on. What such a side
 * reads from the store for itself goes through here.
 */
export function useAsStood<T>(now: T): T {
  const turnsAway = useContext(CardTurnsAway);
  const stood = useRef(now);
  if (!turnsAway) stood.current = now;
  return stood.current;
}

/** `useAsStood` for what one part draws into another's side. */
export function AsStood({ children }: { children: ReactNode }): ReactNode {
  return useAsStood(children);
}
