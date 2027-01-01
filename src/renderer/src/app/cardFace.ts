import { flushSync } from "react-dom";
import { useShellStore } from "./store";

/** Turns a card whose back shows to its face at once, for what reads or marks its body next. */
export function showCardFace(entryId: string | undefined): void {
  const { cardSides, turnCard } = useShellStore.getState();
  if (entryId && cardSides[entryId]?.back) flushSync(() => turnCard(entryId, false));
}
