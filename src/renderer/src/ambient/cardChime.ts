// The card chime (docs/ambient-music.md, "The card chime"): a short two-note
// sound for a card that needs the captain's review or answer. Unlike the
// ambient music's waiting chime it needs no music, and it plays whether or
// not the window has focus.

/** Seconds between two chimes: arrivals closer together than this are one sound. */
export const CHIME_GAP_SECONDS = 1.5;
/** The two notes, a rising fifth, in hertz, and how long each rings, in seconds. */
export const CHIME_NOTES: readonly { hz: number; at: number; ring: number }[] = [
  { hz: 880, at: 0, ring: 0.5 },
  { hz: 1318.5, at: 0.14, ring: 0.7 },
];
const LEVEL = 0.12;

let ctx: AudioContext | null = null;
let lastAt = Number.NEGATIVE_INFINITY;

/** Whether a chime asked for at `nowSeconds` plays, given when the last one did. */
export function chimeDue(nowSeconds: number, lastSeconds: number): boolean {
  return nowSeconds - lastSeconds >= CHIME_GAP_SECONDS;
}

/** Plays the chime for cards that arrived; several at once are one chime. */
export function playCardChime(now: () => number = () => performance.now() / 1000): void {
  const t = now();
  if (!chimeDue(t, lastAt)) return;
  lastAt = t;
  try {
    ctx ??= new AudioContext();
    // A window never pressed may start its audio suspended; resume is best effort.
    void ctx.resume().catch(() => {});
    const start = ctx.currentTime + 0.02;
    for (const note of CHIME_NOTES) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = note.hz;
      const from = start + note.at;
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.exponentialRampToValueAtTime(LEVEL, from + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, from + note.ring);
      osc.connect(gain).connect(ctx.destination);
      osc.start(from);
      osc.stop(from + note.ring + 0.05);
    }
  } catch {
    // No audio device: the card still shows.
  }
}
