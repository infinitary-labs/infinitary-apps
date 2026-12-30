import { describe, expect, it } from "vitest";
import {
  BEHIND_CUTS,
  CORRECTION_CUTS,
  FIRST_WORDS_CUTS,
  PIECE_SECONDS,
  RECORDING_LIMIT_SECONDS,
  RecordingPieces,
} from "./recordingPieces";

// INF-12338's answer: a recording keeps listening past two minutes in
// pieces, each ending in a pause where it can, and only a much longer guard
// ends it. #2389: the words show while the person is still talking, so
// without the live model a piece ends early unless the one before it is still
// being transcribed (docs/composer.md, "Talking for a long time").

/** The capture worklet's frame: 1024 mono samples at the microphone's 48 kHz. */
const RATE = 48_000;
const FRAME = 1024;
/** Speech-loud: a 220 Hz tone at a quarter of full scale, as the e2e stand-in speech is loud. */
const speech = (index: number) =>
  Float32Array.from(
    { length: FRAME },
    (_, i) => Math.sin((2 * Math.PI * 220 * (index * FRAME + i)) / RATE) * 0.25,
  );
/** A pause after the browser's noise suppression: a faint hiss. */
const pause = () => Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? 0.002 : -0.002));

/** Feeds frames until a verdict other than "listen"; returns the seconds it took, or null. */
function secondsUntilVerdict(
  pieces: RecordingPieces,
  frameAt: (seconds: number, index: number) => Float32Array,
  maxSeconds: number,
  cuts = FIRST_WORDS_CUTS,
): { seconds: number; verdict: string } | null {
  for (let index = 0; index * FRAME < maxSeconds * RATE; index++) {
    const verdict = pieces.frame(frameAt((index * FRAME) / RATE, index), cuts);
    if (verdict !== "listen") return { seconds: ((index + 1) * FRAME) / RATE, verdict };
  }
  return null;
}

describe("a recording's pieces", () => {
  it("ends a piece with no pause at two minutes, and starts the next one counting from zero", () => {
    const pieces = new RecordingPieces(RATE);
    pieces.begin(0);
    const first = secondsUntilVerdict(pieces, (_, i) => speech(i), 200);
    expect(first?.verdict).toBe("piece");
    expect(first?.seconds).toBeGreaterThanOrEqual(120);
    expect(first?.seconds).toBeLessThan(120 + FRAME / RATE);
    const second = secondsUntilVerdict(pieces, (_, i) => speech(i), 200);
    expect(second?.seconds).toBeGreaterThanOrEqual(120);
    expect(second?.seconds).toBeLessThan(120 + FRAME / RATE);
  });

  it("counts the pre-roll toward the first piece", () => {
    const pieces = new RecordingPieces(RATE);
    pieces.begin(Math.round(RATE * 0.3));
    const first = secondsUntilVerdict(pieces, (_, i) => speech(i), 200);
    expect(first?.seconds).toBeGreaterThanOrEqual(119.7);
    expect(first?.seconds).toBeLessThan(119.7 + FRAME / RATE);
  });

  // Talks with a 0.3 s breath every ten seconds, starting at 5 s.
  const breathing = (seconds: number, index: number) =>
    seconds % 10 >= 5 && seconds % 10 < 5.3 ? pause() : speech(index);

  it("ends a piece at the first breath past five seconds, so its words show while the person talks", () => {
    const pieces = new RecordingPieces(RATE);
    pieces.begin(0);
    const first = secondsUntilVerdict(pieces, breathing, 200);
    expect(first?.verdict).toBe("piece");
    // The breath at 5 s, once 250 ms of it has passed.
    expect(first?.seconds).toBeGreaterThan(5.25);
    expect(first?.seconds).toBeLessThan(5.3);
    // The next piece counts from the cut: a breath 3 s into it is too early, the one 8 s into it is not.
    const next = secondsUntilVerdict(
      pieces,
      (seconds, index) => (seconds % 5 >= 3 && seconds % 5 < 3.3 ? pause() : speech(index)),
      200,
    );
    expect(next?.seconds).toBeGreaterThan(8.25);
    expect(next?.seconds).toBeLessThan(8.3);
  });

  it("takes a gap too short for a breath only from fifteen seconds in, since a word has gaps that long", () => {
    const pieces = new RecordingPieces(RATE);
    pieces.begin(0);
    // A 0.2 s gap every second; a cut in the 0.17 s one inside "después" read as "despuntado. es".
    const gaps = (seconds: number, index: number) => (seconds % 1 < 0.2 ? pause() : speech(index));
    const first = secondsUntilVerdict(pieces, gaps, 200);
    expect(first?.verdict).toBe("piece");
    expect(first?.seconds).toBeGreaterThan(15.1);
    expect(first?.seconds).toBeLessThan(15.2);
  });

  // #2389 asks for words that keep up with the voice: with those on screen a
  // piece only feeds their correction, and Whisper reads 30 s at a time.
  it("with live words on screen, waits for the end of a sentence and never fills Whisper's 30 s", () => {
    /** Seconds into a talk that pauses this long, every so many seconds, at which its piece ends. */
    const endOf = (pauseSeconds: number, everySeconds: number) => {
      const pieces = new RecordingPieces(RATE);
      pieces.begin(0);
      const talk = (seconds: number, index: number) =>
        seconds % everySeconds >= everySeconds - pauseSeconds ? pause() : speech(index);
      return secondsUntilVerdict(pieces, talk, 200, CORRECTION_CUTS)?.seconds;
    };
    // The stop between two sentences read aloud, a breath, and the shortest gap between two words.
    expect(endOf(0.6, 4.5)).toBeCloseTo(13.4, 1);
    expect(endOf(0.35, 4.5)).toBeCloseTo(22.4, 1);
    expect(endOf(0.2, 4.5)).toBeCloseTo(26.98, 1);
  });

  it("while an earlier piece is still being transcribed, ends one at the first pause past 100 seconds, not mid-word at two minutes", () => {
    const pieces = new RecordingPieces(RATE);
    pieces.begin(0);
    const first = secondsUntilVerdict(pieces, breathing, 200, BEHIND_CUTS);
    expect(first?.verdict).toBe("piece");
    // The breath at 105 s, once 150 ms of it has passed; the one at 95 s is too early.
    expect(first?.seconds).toBeGreaterThan(105.15);
    expect(first?.seconds).toBeLessThan(105.3);
  });

  it("reaches the guard after twenty minutes of talk, and then only listens", () => {
    expect([PIECE_SECONDS, RECORDING_LIMIT_SECONDS]).toEqual([120, 1200]);
    const pieces = new RecordingPieces(RATE);
    pieces.begin(0);
    const verdicts: string[] = [];
    let limitAt = 0;
    for (let index = 0; index * FRAME < 1300 * RATE; index++) {
      const verdict = pieces.frame(speech(index), FIRST_WORDS_CUTS);
      if (verdict === "listen") continue;
      verdicts.push(verdict);
      if (verdict === "limit") limitAt = ((index + 1) * FRAME) / RATE;
    }
    expect(verdicts).toEqual([...new Array(9).fill("piece"), "limit"]);
    expect(limitAt).toBeGreaterThanOrEqual(1200);
    expect(limitAt).toBeLessThan(1200 + FRAME / RATE);
  });
});
