import { TYPING_CONTROL_SELECTOR } from "@shared/keyboardOffer";

/**
 * Every editing control, including a read-only prompt, keeps its keys.
 *
 * Its own file reads no store, so the store's own parts can read it
 * (`typingHold.ts`); `notTypingKeys.ts` reads the store through
 * `focusLanding.ts`.
 */
export function typingTarget(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches(TYPING_CONTROL_SELECTOR))
  );
}
