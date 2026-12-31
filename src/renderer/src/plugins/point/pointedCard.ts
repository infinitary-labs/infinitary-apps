import type { PanelRest } from "@shared/plugins/panelActionIds";
import { useEffect, useSyncExternalStore } from "react";

/**
 * The put-aside card of the one task a panel's page rests on
 * (`frameRealm/rowRest.ts`), which the stage prepares ahead of the press
 * that shows it (docs/renderer.md, "The card you point at"). One at a time:
 * the next rest replaces it. Host-owned view state, like the summary's
 * (./taskPeek.ts); it holds no card, only which.
 */
type Pointed = { cardId: string; frame: HTMLIFrameElement; by: NonNullable<PanelRest>["by"] };

let pointed: Pointed | null = null;
/** What a press under way was pointed at: the press lets go of its row before the card is shown. */
let pressed: Pointed | null = null;
/** What was rested on while that press was under way, prepared once it is done. */
let next: Pointed | null = null;
const listeners = new Set<() => void>();

function set(to: Pointed | null): void {
  if (pointed === to) return;
  pointed = to;
  for (const listener of listeners) listener();
}

export const pointedCard = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get: (): string | null => pointed?.cardId ?? null,
  at: (): Pointed | null => next ?? pointed,
  /** `frame`'s page rests on a task whose put-aside card is `cardId`, or on none with one. */
  rest(
    frame: HTMLIFrameElement | null,
    cardId: string | null,
    by: Pointed["by"] = "pointer",
  ): void {
    if (cardId === null || frame === null) {
      if (pointedCard.at()?.frame === frame) pointedCard.letGo();
      return;
    }
    const at = { cardId, frame, by };
    // A new press goes ahead of the one under way; a mere rest waits for it.
    next = pressed !== null && pointed === pressed && by !== "press" ? at : null;
    if (next === null) set(at);
  },
  letGo(): void {
    next = null;
    if (pressed === null || pointed !== pressed) set(null);
  },
  /** Keeps the card a press was made on until `open` has shown it, then lets it go. */
  async through<T>(open: () => Promise<T>): Promise<T> {
    const mine = pointed;
    pressed = mine;
    try {
      return await open();
    } finally {
      if (pressed === mine) pressed = null;
      if (pointed === mine) {
        set(next);
        next = null;
      }
    }
  },
};

export const usePointedCard = (): string | null =>
  useSyncExternalStore(pointedCard.subscribe, pointedCard.get, pointedCard.get);

/**
 * Lets go of what the page can no longer let go of itself: its frame left
 * the window, or the pointer left the frame straight out of the window,
 * which macOS tells this page alone (INF-702). A button held down keeps the
 * pointer with the page, so its own release decides.
 */
export function useLetGoOfPointedCard(): void {
  const cardId = usePointedCard();
  useEffect(() => {
    if (cardId === null) return;
    const offPage = (target: EventTarget | null) => {
      const at = pointedCard.at();
      if (at?.by === "pointer" && target !== at.frame) pointedCard.letGo();
    };
    const onMove = (event: PointerEvent) => offPage(event.target);
    const onLeave = () => offPage(null);
    const gone = new MutationObserver(() => {
      if (pointedCard.at()?.frame.isConnected === false) pointedCard.letGo();
    });
    gone.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    return () => {
      gone.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
    };
  }, [cardId]);
}
