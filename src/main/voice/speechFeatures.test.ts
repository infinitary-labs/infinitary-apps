import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SpeechFeatures } from "./speechFeatures";

/**
 * What the live model reads of a recording (docs/architecture.md section 8,
 * "Words while the person talks"; #2389 asks for words that
 * keep up with the voice). The model knows only the numbers it was trained on, and wrong
 * ones give wrong words without any error. The fixture is a public-domain
 * LibriVox reading (tests/fixtures/sound/README.md).
 */

const wav = readFileSync(join(__dirname, "../../../tests/fixtures/sound/speech-16k.wav"));
const data = wav.indexOf("data", 12, "latin1") + 8;
const speech = Float32Array.from(
  { length: (wav.length - data) >> 1 },
  (_, i) => wav.readInt16LE(data + i * 2) / 32_768,
);

describe("the live model's speech features", () => {
  it("match the published recipe on real speech", () => {
    const frames = new SpeechFeatures().push(speech);
    // Bands 0, 16, 40, 80 and 127 of the frames at 0, 2.2, 3.8 and 5.55 s, worked out apart
    // from this code: a plain Fourier sum over librosa's Slaney mel bands, as NeMo reads them.
    const bands = [0, 16, 40, 80, 127];
    const recipe: Array<[frame: number, values: number[]]> = [
      [0, [-16.636, -16.636, -16.636, -16.636, -16.636]],
      [220, [-15.59, -4.364, -10.111, -10.564, -16.522]],
      [380, [-13.849, -7.308, -9.02, -9.724, -13.583]],
      [555, [-14.024, -8.438, -10.313, -5.961, -11.363]],
    ];
    for (const [frame, values] of recipe)
      for (const [at, value] of values.entries())
        expect(frames[frame]?.[bands[at] as number]).toBeCloseTo(value, 2);
  });

  it("come out the same however the microphone's sound is split", () => {
    const whole = new SpeechFeatures().push(speech);
    const split = new SpeechFeatures();
    const frames: Float32Array[] = [];
    // A tenth of a second as the window sends it, and the odd lengths at a cut.
    for (let at = 0, turn = 0; at < speech.length; turn++) {
      const length = [1600, 427, 1600, 1, 107][turn % 5] as number;
      frames.push(...split.push(speech.slice(at, at + length)));
      at += length;
    }
    expect(frames).toEqual(whole);
  });
});
