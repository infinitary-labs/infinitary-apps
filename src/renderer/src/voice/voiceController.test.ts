import type { HeardWords } from "@shared/voice";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PcmClip, PcmSound } from "./pcm.worker";
import type { PauseCut } from "./recordingPieces";

const fixture = vi.hoisted(() => ({
  transcribe: vi.fn<(samples: Float32Array) => Promise<string>>(),
  listen: vi.fn<(audio: Float32Array, from: number, last: boolean) => Promise<HeardWords>>(),
  warmUp: vi.fn(async () => {}),
  /** What a release hands out: the rest of the recording, or a clip still being prepared. */
  rest: null as Promise<PcmClip> | null,
  stop: vi.fn(),
  recorder: null as null | {
    onPiece: ((clip: Promise<PcmClip>) => void) | null;
    onSound: ((sound: PcmSound) => void) | null;
    cuts: () => readonly PauseCut[];
  },
}));
vi.mock("./micRecorder", () => ({
  MicRecorder: class {
    onLimitReached = null;
    onPiece = null;
    onSound = null;
    cuts = () => [];
    async start() {
      fixture.recorder = this;
      return { fftSize: 2, getByteTimeDomainData: () => {} };
    }
    beginCapture() {}
    endCapture() {
      return fixture.rest;
    }
    stop() {
      fixture.stop();
    }
  },
}));
vi.mock("./whisperClient", () => ({
  warmUpWhisper: fixture.warmUp,
  transcribeAudio: fixture.transcribe,
  listenLive: fixture.listen,
}));
vi.mock("./liveVoiceLevel", () => ({
  setLiveVoiceLevel: vi.fn(),
  clearLiveVoiceLevel: vi.fn(),
}));

import { BEHIND_CUTS, CORRECTION_CUTS, FIRST_WORDS_CUTS } from "./recordingPieces";
import { voiceController } from "./voiceController";

const listening = () => ({
  onHeard: vi.fn<(piece: number, words: string) => void>(),
  onWords: vi.fn<(piece: number, words: string) => void>(),
  onPieceFailed: vi.fn(),
  onNoLiveModel: vi.fn(),
  onLimit: vi.fn(),
});
const flush = () => new Promise((settled) => setTimeout(settled, 0));

const clipOf = (seconds: number) => ({
  samples: new Float32Array(16000 * seconds).fill(0.2),
  silent: false,
});
/** A release's rest of the recording: 0.1 s, as an accidental press would be. */
const TAP = clipOf(0.1);

/** Cuts a piece off the way the recorder does: its last sound first, then its clip. */
function cutOff(clip: PcmClip): void {
  fixture.recorder?.onSound?.({ sound: clip.samples, last: true });
  fixture.recorder?.onPiece?.(Promise.resolve(clip));
}
/** Lets go of the key, with what is left of the recording. */
function release(held: boolean, rest: PcmClip): Promise<void> {
  fixture.rest = Promise.resolve(rest);
  const finished = voiceController.finish(held);
  fixture.recorder?.onSound?.({ sound: rest.samples, last: true });
  return finished;
}

beforeEach(() => {
  fixture.transcribe.mockReset().mockResolvedValue("hello captain");
  // No live model on this computer, unless a test brings one.
  fixture.listen.mockReset().mockResolvedValue({ none: "no-model" });
  fixture.warmUp.mockClear();
  fixture.stop.mockClear();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

describe("voice capture duration", () => {
  it("transcribes a short tap-to-toggle session rather than dropping it as a short hold", async () => {
    const opened = listening();
    await voiceController.start(opened);
    await release(false, TAP);
    expect(fixture.transcribe).toHaveBeenCalledWith(TAP.samples);
    expect(opened.onWords).toHaveBeenCalledExactlyOnceWith(0, "hello captain");
  });

  it("drops an in-flight transcript when abandoned", async () => {
    let resolve!: (text: string) => void;
    fixture.transcribe.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
    const opened = listening();
    await voiceController.start(opened);
    const finished = release(false, TAP);
    await flush();
    voiceController.abandon();
    resolve("discard me");
    await finished;
    expect(opened.onWords).not.toHaveBeenCalled();
  });

  it("releases the microphone before PCM preparation resolves and discards an abandoned clip", async () => {
    let resolve!: (clip: PcmClip) => void;
    fixture.rest = new Promise((done) => {
      resolve = done;
    });
    await voiceController.start(listening());
    const finished = voiceController.finish();
    expect(fixture.stop).toHaveBeenCalledOnce();
    voiceController.abandon();
    resolve(TAP);
    await finished;
    expect(fixture.transcribe).not.toHaveBeenCalled();
  });

  it("still drops a short hold, its live words too", async () => {
    fixture.listen.mockResolvedValue({ text: "uh" });
    const opened = listening();
    await voiceController.start(opened);
    await release(true, TAP);
    expect(fixture.transcribe).not.toHaveBeenCalled();
    expect(opened.onHeard).not.toHaveBeenCalled();
  });
});

// INF-12338's answer: a recording past two minutes hands its pieces out as it goes.
describe("a recording in pieces", () => {
  it("gives each piece's words in order while listening, and the last piece's after them", async () => {
    const opened = listening();
    let firstDone!: (text: string) => void;
    fixture.transcribe
      .mockImplementationOnce(() => new Promise((done) => (firstDone = done)))
      .mockResolvedValueOnce("second piece")
      .mockResolvedValueOnce("last piece");
    await voiceController.start(opened);
    cutOff(clipOf(120));
    cutOff(clipOf(120));
    const finished = release(false, TAP);
    await flush();
    // The first piece is still coming back: nothing after it may land first.
    expect(opened.onWords).not.toHaveBeenCalled();
    firstDone("first piece");
    await finished;
    expect(opened.onWords.mock.calls).toEqual([
      [0, "first piece"],
      [1, "second piece"],
      [2, "last piece"],
    ]);
  });

  // #2389: pieces are cut early for live text, and transcribed one at a time.
  it("cuts no more pieces early while any is still being transcribed", async () => {
    const waiting: Array<(text: string) => void> = [];
    fixture.transcribe.mockImplementation(() => new Promise((done) => waiting.push(done)));
    await voiceController.start(listening());
    cutOff(clipOf(5));
    cutOff(clipOf(5));
    await flush();
    waiting.shift()?.("first piece");
    await flush();
    expect(fixture.recorder?.cuts()).toBe(BEHIND_CUTS);
    waiting.shift()?.("second piece");
    await flush();
    expect(fixture.recorder?.cuts()).toBe(FIRST_WORDS_CUTS);
    voiceController.abandon();
  });

  it("keeps a short last word said just before the key is released", async () => {
    fixture.transcribe.mockResolvedValueOnce("first piece").mockResolvedValueOnce("right?");
    const opened = listening();
    await voiceController.start(opened);
    cutOff(clipOf(5));
    await release(true, TAP);
    expect(opened.onWords).toHaveBeenLastCalledWith(1, "right?");
    expect(opened.onNoLiveModel).toHaveBeenCalledOnce();
  });

  // #2389's review: at a cut on every breath, a short "Okay." is a piece of its own. The words
  // are Whisper's own for recorded speech, and "you" is what it made of a can being opened.
  it.each([
    {
      name: "keeps an okay and a thank you said beside other words, and no noise",
      heard: ["Okay.", "The answer is no.", "you", "Thank you."],
      kept: [
        [0, "Okay."],
        [1, "The answer is no."],
        [3, "Thank you."],
      ],
    },
    {
      name: "drops them from a recording with no other words, where noise makes them too",
      heard: ["Thank you.", ".", "Thank you."],
      kept: [],
    },
  ])("$name", async ({ heard, kept }) => {
    for (const words of heard) fixture.transcribe.mockResolvedValueOnce(words);
    const opened = listening();
    await voiceController.start(opened);
    for (let piece = 1; piece < heard.length; piece++) cutOff(clipOf(5));
    await release(true, TAP);
    expect(opened.onWords.mock.calls).toEqual(kept);
  });

  it("drops a piece still coming back when the recording is abandoned", async () => {
    const opened = listening();
    let done!: (text: string) => void;
    fixture.transcribe.mockImplementationOnce(() => new Promise((ok) => (done = ok)));
    await voiceController.start(opened);
    cutOff(clipOf(120));
    await flush();
    voiceController.abandon();
    done("discard me");
    await flush();
    expect(opened.onWords).not.toHaveBeenCalled();
  });

  // The maintainers' review of #3759: a newer recording dropped the words a waiting send needed.
  it("abandons no words a send waits for, as when Esc comes before a newer recording opens", async () => {
    const done: Array<(text: string) => void> = [];
    fixture.transcribe.mockImplementation(() => new Promise((ok) => done.push(ok)));
    let awaited = true;
    const opened = { ...listening(), awaited: () => awaited };
    await voiceController.start(opened);
    cutOff(clipOf(5));
    const finished = release(false, TAP);
    await flush();
    voiceController.abandon();
    done.shift()?.("first piece");
    await flush();
    expect(opened.onWords.mock.calls).toEqual([[0, "first piece"]]);

    awaited = false;
    voiceController.abandon();
    done.shift()?.("last piece");
    await finished;
    expect(opened.onWords).toHaveBeenCalledOnce();
  });

  it("says a piece failed and goes on to the next", async () => {
    const opened = listening();
    fixture.transcribe
      .mockRejectedValueOnce(new Error("whisper failed"))
      .mockResolvedValueOnce("second piece")
      .mockResolvedValueOnce("last piece");
    await voiceController.start(opened);
    cutOff(clipOf(120));
    cutOff(clipOf(120));
    await release(false, TAP);
    expect(opened.onPieceFailed).toHaveBeenCalledOnce();
    expect(opened.onWords.mock.calls).toEqual([
      [1, "second piece"],
      [2, "last piece"],
    ]);
  });

  it("fails when the last piece could not be transcribed, so nothing is sent without it", async () => {
    fixture.transcribe
      .mockResolvedValueOnce("first piece")
      .mockRejectedValueOnce(new Error("whisper failed"));
    await voiceController.start(listening());
    cutOff(clipOf(5));
    await expect(release(false, TAP)).rejects.toThrow("whisper failed");
  });
});

// #2389 asks for words that keep up with the voice, and Whisper alone trailed
// it by 5 to 8 seconds: a second, quicker model shows the words
// while they are spoken, and Whisper corrects them (docs/architecture.md
// section 8, "Words while the person talks").
describe("a recording heard live", () => {
  /** Answers each live request when the test says so. */
  const answers: Array<(words: HeardWords) => void> = [];
  beforeEach(() => {
    answers.length = 0;
    fixture.listen.mockImplementation(() => new Promise((done) => answers.push(done)));
  });
  const say = (seconds: number) =>
    fixture.recorder?.onSound?.({ sound: clipOf(seconds).samples, last: false });

  it("shows words before a piece ends, and Whisper's for the whole piece after it", async () => {
    fixture.transcribe.mockResolvedValue("Fix the reply row.");
    const opened = listening();
    await voiceController.start(opened);
    say(0.5);
    answers.shift()?.({ text: "fix the" });
    await flush();
    expect(opened.onHeard).toHaveBeenLastCalledWith(0, "fix the");
    const finished = release(true, clipOf(1.5));
    answers.shift()?.({ text: "fix the reply row" });
    await finished;
    await flush();
    expect(opened.onHeard).toHaveBeenLastCalledWith(0, "fix the reply row");
    expect(opened.onWords).toHaveBeenCalledExactlyOnceWith(0, "Fix the reply row.");
  });

  it("finishes at the release's last live word, without the wait for Whisper", async () => {
    fixture.transcribe.mockImplementation(() => new Promise(() => {}));
    await voiceController.start(listening());
    cutOff(clipOf(8));
    cutOff(clipOf(8));
    const finished = release(true, { ...clipOf(1.5), silent: true });
    answers.shift()?.({ text: "fix the reply row" });
    let settled = false;
    void finished.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    answers.shift()?.({ text: "and the docs" });
    await flush();
    answers.shift()?.({ text: "" });
    await flush();
    expect(settled).toBe(true);
  });

  // Of 83 people saying "okay", "thanks" or "bye" on their own, the live model heard under half.
  it("waits for Whisper where the live model heard no word in a sound, as with a short one", async () => {
    let read!: (text: string) => void;
    fixture.transcribe.mockResolvedValueOnce("Should I delete it?");
    fixture.transcribe.mockImplementation(() => new Promise((done) => (read = done)));
    const opened = listening();
    await voiceController.start(opened);
    cutOff(clipOf(8));
    answers.shift()?.({ text: "should i delete it" });
    const finished = release(true, clipOf(1.5));
    await flush();
    answers.shift()?.({ text: "" });
    let settled = false;
    void finished.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    read("No.");
    await finished;
    expect(opened.onWords).toHaveBeenLastCalledWith(1, "No.");
  });

  it("goes on with Whisper alone, in short pieces, when the live model stops on the way", async () => {
    fixture.transcribe.mockResolvedValue("Fix the reply row.");
    const opened = listening();
    await voiceController.start(opened);
    expect(fixture.recorder?.cuts()).toBe(CORRECTION_CUTS);
    say(0.5);
    answers.shift()?.({ none: "lost" });
    await flush();
    expect(fixture.recorder?.cuts()).toBe(FIRST_WORDS_CUTS);
    say(0.5);
    expect(answers).toEqual([]);
    await release(true, clipOf(1.5));
    expect(opened.onWords.mock.calls).toEqual([[0, "Fix the reply row."]]);
    expect(opened.onNoLiveModel).not.toHaveBeenCalled();
  });

  // #2389's review: Whisper makes "Thank you." of noise and of quiet speech, and of a real one.
  it("keeps live words over a stock phrase, and takes a held okay once it hears somebody talk", async () => {
    for (const words of ["Okay.", "Thank you."]) fixture.transcribe.mockResolvedValueOnce(words);
    const opened = listening();
    await voiceController.start(opened);
    cutOff(clipOf(8));
    answers.shift()?.({ text: "" });
    await flush();
    expect(opened.onWords).not.toHaveBeenCalled();
    const finished = release(true, clipOf(1.5));
    answers.shift()?.({ text: "fix the reply row" });
    await finished;
    await flush();
    expect(opened.onWords.mock.calls).toEqual([[0, "Okay."]]);
  });

  it("keeps words the person can see when only their correction fails, and says nothing of it", async () => {
    fixture.transcribe.mockRejectedValue(new Error("whisper failed"));
    const opened = listening();
    await voiceController.start(opened);
    cutOff(clipOf(8));
    const finished = release(true, clipOf(1.5));
    answers.shift()?.({ text: "fix the reply row" });
    await flush();
    answers.shift()?.({ text: "and the docs" });
    await finished;
    await flush();
    expect(opened.onPieceFailed).not.toHaveBeenCalled();
  });

  // Found while measuring #2389 in the app: a frozen live model held a release
  // for its whole four-minute limit.
  it("finishes with Whisper's words when the live model never answers", async () => {
    fixture.transcribe.mockResolvedValue("Fix the reply row.");
    const opened = listening();
    await voiceController.start(opened);
    say(0.5);
    await release(true, clipOf(1.5));
    expect(opened.onWords.mock.calls).toEqual([[0, "Fix the reply row."]]);
  });

  // Loading both at once kept the first words 2 s longer on an M4 MacBook Air.
  it("loads Whisper only once the live model has answered", async () => {
    await voiceController.start(listening());
    say(0.5);
    await flush();
    expect(fixture.warmUp).not.toHaveBeenCalled();
    answers.shift()?.({ text: "fix" });
    await flush();
    expect(fixture.warmUp).toHaveBeenCalledOnce();
    voiceController.abandon();
  });

  it("drops live words still coming when the recording is abandoned", async () => {
    const opened = listening();
    await voiceController.start(opened);
    say(0.5);
    voiceController.abandon();
    answers.shift()?.({ text: "discard me" });
    await flush();
    expect(opened.onHeard).not.toHaveBeenCalled();
  });
});

// Formal verification, bounded check. The rule, from INF-12338's answer ("each
// new piece's words follow at the caret"): a recording's words land in the
// order they were spoken - every piece's before any later piece's, and the
// last piece's after all of them - whatever order the transcriptions are
// ready to come back in. Every order of resolving the transcriptions in
// flight, for recordings of up to 4 pieces before the last, runs on the real
// controller.
describe("the order a long recording's words land in", () => {
  /** Runs one recording of `pieces` pieces, resolving in-flight transcriptions as `choices` picks. */
  async function run(
    pieces: number,
    choices: number[],
  ): Promise<{ words: string[]; branching: number[] }> {
    const pending: Array<{ text: string; resolve: (text: string) => void }> = [];
    fixture.transcribe
      .mockReset()
      .mockImplementation(
        (samples) => new Promise((resolve) => pending.push({ text: `${samples.length}`, resolve })),
      );
    const words: string[] = [];
    const opened = listening();
    opened.onWords.mockImplementation((_piece, text) => words.push(text));
    await voiceController.start(opened);
    for (let piece = 1; piece <= pieces; piece++) cutOff(clipOf(piece));
    let finished = false;
    const result = release(false, TAP).then(() => {
      finished = true;
    });
    const branching: number[] = [];
    for (let step = 0; ; step++) {
      await flush();
      if (finished) break;
      if (pending.length === 0) throw new Error("A transcription never started");
      branching.push(pending.length);
      const [next] = pending.splice(choices[step] ?? 0, 1);
      next?.resolve(next.text);
    }
    await result;
    return { words, branching };
  }

  it("lands every piece in spoken order, the last piece after them all, for every order up to 4 pieces", async () => {
    let orders = 0;
    for (let pieces = 0; pieces <= 4; pieces++) {
      const spoken = [
        ...Array.from({ length: pieces }, (_, i) => `${(i + 1) * 16000}`),
        `${TAP.samples.length}`,
      ];
      // Depth-first over every choice of which in-flight transcription comes back next.
      const stack: number[][] = [[]];
      while (stack.length > 0) {
        const choices = stack.pop() ?? [];
        const { words, branching } = await run(pieces, choices);
        orders++;
        expect(words).toEqual(spoken);
        for (let step = choices.length; step < branching.length; step++) {
          for (let other = 1; other < (branching[step] ?? 1); other++) {
            stack.push([...choices, ...new Array(step - choices.length).fill(0), other]);
          }
        }
      }
    }
    expect(orders).toBeGreaterThanOrEqual(5);
  });
});
