// The chime for a new card (docs/new-card-sound.md): while the captain's
// Sound for new cards switch is on, each list that brings cards the window
// never held before plays the chosen chime once, then at least a second of
// quiet passes before another can play, so a burst of cards sounds once.
// Like the ambient music, it stays quiet while voice input listens, during a
// call with the first mate, and while a card's sound clip or a demo recording
// with sound plays.
//
// Each chime opens its own audio and closes it once the chime ends, since an
// open audio context holds the computer awake.
//
// The window counts what it played on the document: `data-new-card-sounds`
// for arrivals, `data-new-card-previews` for the picker's previews, and
// `data-new-card-chime` names the last chime it played.

import { type NewCardChime, newCardChimeOf } from "@shared/newCardChimes";
import { shouldHush } from "../ambient/ambient";
import { useShellStore } from "../app/store";
import { CHIMES } from "./newCardChimes";
import { onNewCards } from "./newCardSignal";

/** The quiet after a chime ends before another may play, in seconds. */
export const QUIET_AFTER_CHIME_SECONDS = 1;
/** How far ahead of now a chime starts, in seconds, so its first tone is never cut. */
const LEAD_SECONDS = 0.02;

let sounded = 0;
let previewed = 0;

/** Plays one chime; returns how long it lasts, in seconds, or null when the window has no audio. */
function playChime(chime: NewCardChime): number | null {
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ latencyHint: "interactive" });
  } catch {
    return null;
  }
  try {
    const at = ctx.currentTime + LEAD_SECONDS;
    const end = CHIMES[chime](ctx, at, ctx.destination);
    void ctx.resume().catch(() => {});
    setTimeout(
      () => {
        void ctx.close().catch(() => {});
      },
      (end - ctx.currentTime) * 1000 + 100,
    );
    document.documentElement.dataset.newCardChime = chime;
    return end - at;
  } catch {
    void ctx.close().catch(() => {});
    return null;
  }
}

/** Plays a chime once for the picker, whatever the switch says: the captain asked to hear it. */
export function previewChime(chime: string): void {
  if (playChime(newCardChimeOf(chime)) === null) return;
  previewed += 1;
  document.documentElement.dataset.newCardPreviews = String(previewed);
}

/**
 * Plays the chosen chime as new cards arrive, in the main window only; call
 * once the saved look is read. Returns the unsubscribe.
 */
export function followNewCardSound(): () => void {
  let quietUntil = 0;
  return onNewCards(() => {
    const { newCardSound, newCardChime } = useShellStore.getState();
    if (!newCardSound || shouldHush()) return;
    // The page's own clock, which never runs backward as the wall clock can.
    const now = performance.now();
    if (now < quietUntil) return;
    const seconds = playChime(newCardChimeOf(newCardChime));
    if (seconds === null) return;
    quietUntil = now + (seconds + QUIET_AFTER_CHIME_SECONDS) * 1000;
    sounded += 1;
    document.documentElement.dataset.newCardSounds = String(sounded);
  });
}
