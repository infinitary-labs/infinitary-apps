/**
 * The sound features the live model reads (docs/architecture.md section 8,
 * "Words while the person talks"): 128 log-mel bands every 10 ms, worked out
 * as the sound comes in. The numbers are the ones the model was trained on
 * (NeMo's FilterbankFeatures, unnormalized), so none is a setting.
 */
const SAMPLE_RATE = 16_000;
export const FEATURE_BANDS = 128;
const HOP = 160;
const WINDOW = 400;
const FFT = 512;
const BINS = FFT / 2 + 1;
const PRE_EMPHASIS = 0.97;
const LOG_FLOOR = 2 ** -24;

const HANN = Float64Array.from(
  { length: WINDOW },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)),
);

// Slaney's mel scale: straight to 1 kHz, logarithmic above it.
const MEL_BREAK_HZ = 1000;
const MEL_BREAK = MEL_BREAK_HZ / (200 / 3);
const MEL_LOG_STEP = Math.log(6.4) / 27;
const toMel = (hz: number) =>
  hz < MEL_BREAK_HZ ? hz / (200 / 3) : MEL_BREAK + Math.log(hz / MEL_BREAK_HZ) / MEL_LOG_STEP;
const toHz = (mel: number) =>
  mel < MEL_BREAK ? mel * (200 / 3) : MEL_BREAK_HZ * Math.exp(MEL_LOG_STEP * (mel - MEL_BREAK));

/** Each band's first FFT bin and its weights from there, area-normalized. */
const BANDS = (() => {
  const top = toMel(SAMPLE_RATE / 2);
  const edges = Array.from({ length: FEATURE_BANDS + 2 }, (_, i) =>
    toHz((top * i) / (FEATURE_BANDS + 1)),
  );
  return Array.from({ length: FEATURE_BANDS }, (_, band) => {
    const [low, mid, high] = edges.slice(band, band + 3) as [number, number, number];
    const weights: number[] = [];
    let first = 0;
    for (let bin = 0; bin < BINS; bin++) {
      const hz = (bin * SAMPLE_RATE) / FFT;
      const weight = Math.min((hz - low) / (mid - low), (high - hz) / (high - mid));
      if (weight <= 0) continue;
      if (weights.length === 0) first = bin;
      weights.push((weight * 2) / (high - low));
    }
    return { first, weights: Float64Array.from(weights) };
  });
})();

const COS = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const SIN = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / FFT));

/** An in-place radix-2 FFT of `FFT` points. */
function transform(re: Float64Array, im: Float64Array): void {
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let size = 2; size <= FFT; size *= 2) {
    const half = size / 2;
    const step = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step] as number;
        const s = SIN[k * step] as number;
        const a = start + k;
        const b = a + half;
        const x = (re[b] as number) * c + (im[b] as number) * s;
        const y = (im[b] as number) * c - (re[b] as number) * s;
        re[b] = (re[a] as number) - x;
        im[b] = (im[a] as number) - y;
        re[a] = (re[a] as number) + x;
        im[a] = (im[a] as number) + y;
      }
    }
  }
}

/** Turns sound into feature frames as it comes in. Frame n is centered on sample n × 160. */
export class SpeechFeatures {
  /** Pre-emphasized samples from `heldFrom` on, with half a window of silence before the first. */
  private held = new Float64Array(WINDOW / 2);
  private last = 0;
  private readonly re = new Float64Array(FFT);
  private readonly im = new Float64Array(FFT);

  /** The frames `samples` completes, in order. */
  push(samples: Float32Array): Float32Array[] {
    const held = new Float64Array(this.held.length + samples.length);
    held.set(this.held);
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i] as number;
      held[this.held.length + i] = sample - PRE_EMPHASIS * this.last;
      this.last = sample;
    }
    const frames: Float32Array[] = [];
    let at = 0;
    for (; at + WINDOW <= held.length; at += HOP) frames.push(this.frame(held, at));
    this.held = held.slice(at);
    return frames;
  }

  private frame(held: Float64Array, at: number): Float32Array {
    const re = this.re;
    const im = this.im;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WINDOW; i++) re[i] = (held[at + i] as number) * (HANN[i] as number);
    transform(re, im);
    const out = new Float32Array(FEATURE_BANDS);
    for (let band = 0; band < FEATURE_BANDS; band++) {
      const { first, weights } = BANDS[band] as (typeof BANDS)[number];
      let energy = 0;
      for (let i = 0; i < weights.length; i++) {
        const r = re[first + i] as number;
        const m = im[first + i] as number;
        energy += (weights[i] as number) * (r * r + m * m);
      }
      out[band] = Math.log(energy + LOG_FLOOR);
    }
    return out;
  }
}
