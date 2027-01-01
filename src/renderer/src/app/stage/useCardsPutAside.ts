import type { Card } from "@shared/cards";
import { useSyncExternalStore } from "react";
import { projectFocus } from "../projectFocus";
import { cardsPutAside } from "../stackActions";
import { useShellStore } from "../store";

/**
 * The cards Bring all back would bring back (`cardsPutAside`), as they change.
 * The task board alone can move one into or out of the project focus while the
 * shell's state stays the same object, so this listens to the focus itself.
 */
export function useCardsPutAside(): Card[] {
  const cards = useShellStore((s) => s.cards);
  const letThroughCardIds = useShellStore((s) => s.letThroughCardIds);
  const letThroughFocus = useShellStore((s) => s.letThroughFocus);
  const aside = () => cardsPutAside({ cards, letThroughCardIds, letThroughFocus });
  const ids = () =>
    aside()
      .map((card) => card.id)
      .join();
  useSyncExternalStore(projectFocus.subscribe, ids, ids);
  return aside();
}
