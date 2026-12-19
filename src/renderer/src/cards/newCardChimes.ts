// The new-card chimes (docs/new-card-sound.md), each made only of
// oscillators, as the ambient instruments are, so the app ships no sound
// file. Each plays into `out` from `at`, in the context's seconds, and
// returns when its last tone has stopped.

import type { NewCardChime } from "@shared/newCardChimes";

type Partial = readonly [ratio: number, level: number, life?: number];

/** Partials above this, in Hz, are left out: they only hiss on small speakers. */
const HIGHEST_PARTIAL = 10_500;
/** The level a tone fades to; an exponential ramp cannot reach zero. */
const FADED = 0.0003;
/** How long each oscillator runs past its tone's fade, in seconds, so nothing clicks. */
const TAIL = 0.05;

const midiHz = (note: number): number => 440 * 2 ** ((note - 69) / 12);

function tone(
  ctx: BaseAudioContext,
  out: AudioNode,
  {
    note,
    at,
    peak,
    attack = 0.004,
    decay,
    partials,
    pan = 0,
    drop = 0,
  }: {
    note: number;
    at: number;
    peak: number;
    attack?: number;
    decay: number;
    partials: readonly Partial[];
    pan?: number;
    /** The pitch it slides to over the first 60% of its decay, as a ratio; 0 holds it. */
    drop?: number;
  },
): number {
  const f = midiHz(note);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(peak, at + attack);
  amp.gain.exponentialRampToValueAtTime(FADED, at + decay);
  const panner = ctx.createStereoPanner();
  panner.pan.value = pan;
  amp.connect(panner).connect(out);
  for (const [ratio, level, life = 1] of partials) {
    if (f * ratio > HIGHEST_PARTIAL) continue;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(f * ratio, at);
    if (drop) osc.frequency.exponentialRampToValueAtTime(f * ratio * drop, at + decay * 0.6);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, at);
    if (life < 1) gain.gain.exponentialRampToValueAtTime(FADED, at + decay * life);
    osc.connect(gain).connect(amp);
    osc.start(at);
    osc.stop(at + decay + TAIL);
  }
  return at + decay + TAIL;
}

const GLASS: readonly Partial[] = [
  [1, 1],
  [2.76, 0.18],
  [5.4, 0.05],
];

export const CHIMES: Record<
  NewCardChime,
  (ctx: BaseAudioContext, at: number, out: AudioNode) => number
> = {
  // Two glass tones rising a fifth.
  glass: (ctx, at, out) => {
    tone(ctx, out, { note: 81, at, peak: 0.16, decay: 0.5, partials: GLASS, pan: -0.15 });
    return tone(ctx, out, {
      note: 88,
      at: at + 0.09,
      peak: 0.13,
      decay: 0.5,
      partials: GLASS,
      pan: 0.15,
    });
  },
  // One small bell, its bright partials fading first.
  bell: (ctx, at, out) =>
    tone(ctx, out, {
      note: 84,
      at,
      peak: 0.15,
      decay: 0.9,
      partials: [
        [1, 1],
        [2.0, 0.35, 0.5],
        [3.01, 0.2, 0.3],
        [4.18, 0.12, 0.2],
        [5.43, 0.06, 0.15],
      ],
    }),
  // Three quick wooden notes up a major chord.
  marimba: (ctx, at, out) => {
    let end = at;
    for (const [i, [note, delay]] of (
      [
        [72, 0],
        [76, 0.07],
        [79, 0.14],
      ] as const
    ).entries()) {
      end = tone(ctx, out, {
        note,
        at: at + delay,
        peak: 0.2 - i * 0.02,
        attack: 0.003,
        decay: 0.32,
        partials: [
          [1, 1],
          [3.93, 0.25, 0.25],
          [9.2, 0.06, 0.1],
        ],
        pan: -0.2 + i * 0.2,
      });
    }
    return end;
  },
  // One round tone sliding a little lower.
  drop: (ctx, at, out) =>
    tone(ctx, out, {
      note: 79,
      at,
      peak: 0.22,
      attack: 0.008,
      decay: 0.28,
      drop: 0.7,
      partials: [
        [1, 1],
        [2, 0.08],
      ],
    }),
  // Two glass tones falling a major third, like a quiet doorbell.
  dingdong: (ctx, at, out) => {
    tone(ctx, out, { note: 88, at, peak: 0.14, decay: 0.55, partials: GLASS, pan: 0.1 });
    return tone(ctx, out, {
      note: 84,
      at: at + 0.22,
      peak: 0.15,
      decay: 0.7,
      partials: GLASS,
      pan: -0.1,
    });
  },
};
