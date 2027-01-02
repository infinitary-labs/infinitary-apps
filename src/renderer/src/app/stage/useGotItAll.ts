import type { CardPressInput } from "@shared/cards";
import { changesOff } from "../../devices/viewWords";
import { notesToGotIt } from "../stackActions";
import { useShellStore } from "../store";

/** The list head's Got it on every merge note: how many notes it presses now, and the press (issue #3258). */
export function useGotItAll() {
  const pressEveryGotIt = useShellStore((s) => s.pressEveryGotIt);
  const gotItCount = useShellStore((s) => (changesOff(s.thisMac) ? 0 : notesToGotIt(s).length));
  return { gotItCount, onGotItAll: (input?: CardPressInput) => void pressEveryGotIt(input) };
}
