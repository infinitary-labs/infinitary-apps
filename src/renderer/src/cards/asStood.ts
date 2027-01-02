import { createContext, useContext, useRef } from "react";

/** A phone's card turns from the side still drawn, and does not stand edge-on yet (`useCardTurn`). */
export const CardTurnsAway = createContext(false);

/**
 * What a card draws: `now`, but what it last drew while the card turns from
 * its drawn side, so nothing moves before the turn. `live` is for what the
 * side it turns to takes at once.
 */
export function useAsStood<T>(now: T, live = false): T {
  const turnsAway = useContext(CardTurnsAway);
  const stood = useRef(now);
  if (live || !turnsAway) stood.current = now;
  return stood.current;
}
