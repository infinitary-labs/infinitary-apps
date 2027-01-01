import { readFileSync } from "node:fs";
import { join } from "node:path";

const wav = readFileSync(join(__dirname, "../fixtures/sound/speech-16k.wav"));
const data = wav.indexOf("data", 12, "latin1") + 8;

/** The LibriVox reading in tests/fixtures/sound (README.md there), as the microphone's samples. */
export const speech = Float32Array.from(
  { length: (wav.length - data) >> 1 },
  (_, i) => wav.readInt16LE(data + i * 2) / 32_768,
);
