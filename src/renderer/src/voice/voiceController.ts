import { clearLiveVoiceLevel, setLiveVoiceLevel } from "./liveVoiceLevel";
import { LiveWords } from "./liveWords";
import { MicRecorder } from "./micRecorder";
import { microphone } from "./microphone";
import type { PcmClip, PcmSound } from "./pcm.worker";
import { BEHIND_CUTS, CORRECTION_CUTS, FIRST_WORDS_CUTS, type PauseCut } from "./recordingPieces";
import { isCourtesy, isLikelyHallucination, VOICE_SAMPLE_RATE } from "./voiceInput";
import { transcribeAudio, warmUpWhisper } from "./whisperClient";

/** Short holds are accidental; tap-to-toggle and explicit controls may finish sooner. */
const MIN_CLIP_SECONDS = 0.4;

/** What came of a piece's live words: all of them, a whole piece with none, or a model that stopped on the way. */
type Heard = "words" | "nothing" | "cut";

class HeardLater {
  settle: (heard: Heard) => void = () => {};
  readonly known = new Promise<Heard>((resolve) => {
    this.settle = resolve;
  });
}

/** What a recording tells its owner, until every piece of it is read. */
export type Listening = {
  /** All that the live model has heard so far of a piece, counted from 0. */
  onHeard: (piece: number, words: string) => void;
  /** What Whisper made of a whole piece, in the order they were spoken. A piece may have none. */
  onWords: (piece: number, words: string) => void;
  /** A piece before the last whose words never came, and why; listening goes on. */
  onPieceFailed: (error: unknown) => void;
  /** A send waits for the words, so abandoning them drops nothing while it does. */
  awaited?: () => boolean;
  /** The live model is not on this computer, so its words come a piece at a time. */
  onNoLiveModel: () => void;
  /** The recording guard ended capture; finish it like a release. */
  onLimit: () => void;
};

/**
 * One recording's pieces on their way to words. Each is heard live as it is
 * spoken and read by Whisper once it is cut off, one after another.
 */
class Recording {
  private readonly pieces: Array<{ heard: HeardLater; read: Promise<void> }> = [];
  private readonly live: LiveWords;
  private hearsLive = true;
  private warmed = false;
  private unread = 0;
  private samples = 0;
  private held = false;
  private abandoned = false;
  /** The pieces somebody talks in: the live model has words there, or Whisper more than a stock phrase. */
  private readonly spoken = new Set<number>();
  /** Courtesies read before there was one, which a noise alone could have made. */
  private readonly unproven: Array<[piece: number, words: string]> = [];

  constructor(private readonly listening: Listening) {
    this.live = new LiveWords({
      heard: (piece, words, last) => {
        if (words) {
          this.spoken.add(piece);
          listening.onHeard(piece, words);
          this.putProven();
        }
        if (last) this.pieces[piece]?.heard.settle(words ? "words" : "nothing");
        this.warmWhisper();
      },
      ended: (why) => {
        this.hearsLive = false;
        for (const { heard } of this.pieces) heard.settle("cut");
        this.warmWhisper();
        if (why === "no-model") listening.onNoLiveModel();
      },
    });
  }

  /** Where the next piece may end, by who shows its words and whether Whisper is behind. */
  cuts(): readonly PauseCut[] {
    if (this.unread > 0) return BEHIND_CUTS;
    return this.hearsLive ? CORRECTION_CUTS : FIRST_WORDS_CUTS;
  }

  sound({ sound, last }: PcmSound): void {
    this.samples += sound.length;
    if (last && this.accidental()) this.live.stop();
    else this.live.push(sound, last);
  }

  /** A piece is cut off, and listening goes on whatever comes of it. */
  piece(clip: Promise<PcmClip>): void {
    this.cutOff(clip, (error) => {
      if (!this.abandoned) this.listening.onPieceFailed(error);
    });
  }

  /**
   * The last piece is cut off by a release. Settles once every word is in,
   * live or read, and fails when the last piece has none.
   */
  async finish(clip: Promise<PcmClip>, held: boolean): Promise<void> {
    this.held = held;
    const failures: unknown[] = [];
    this.cutOff(clip, (error) => failures.push(error));
    // A live model that fell behind or hangs never holds up words Whisper already has.
    const pieces = await Promise.all(
      this.pieces.map(async ({ heard, read }) => ({
        heard: await Promise.race([heard.known, read.then(() => "cut" as const)]),
        read,
      })),
    );
    // Whisper knows languages the live model does not, so a recording with no live word waits for it.
    const mute = !pieces.some(({ heard }) => heard === "words");
    await Promise.all(
      pieces.map(({ heard, read }) => (mute || heard === "cut" ? read : undefined)),
    );
    if (failures.length > 0) throw failures[0];
  }

  abandon(): void {
    if (this.listening.awaited?.()) return;
    this.abandoned = true;
    this.live.stop();
    for (const { heard } of this.pieces) heard.settle("cut");
  }

  private cutOff(clip: Promise<PcmClip>, failed: (error: unknown) => void): void {
    const heard = new HeardLater();
    if (!this.hearsLive) heard.settle("cut");
    const index = this.pieces.length;
    const earlier = this.pieces.at(-1)?.read ?? Promise.resolve();
    this.unread++;
    const read = earlier
      .then(() => this.read(clip, index, heard))
      .catch(async (error: unknown) => {
        // The voice log has the failure; words the person can already see need no notice about it.
        if ((await heard.known) !== "words") failed(error);
      })
      .then(() => {
        this.unread--;
      });
    this.pieces.push({ heard, read });
  }

  /**
   * Loads Whisper while the person talks, once the live model has answered:
   * loading both at once keeps the first words waiting, and Whisper's come later.
   */
  private warmWhisper(): void {
    if (this.warmed) return;
    this.warmed = true;
    void warmUpWhisper().catch(() => {});
  }

  /** A hold too short to be meant. Past a cut, a short rest is the end of a long one. */
  private accidental(): boolean {
    return (
      this.held && this.pieces.length === 1 && this.samples < VOICE_SAMPLE_RATE * MIN_CLIP_SECONDS
    );
  }

  private putProven(): void {
    if (this.spoken.size === 0) return;
    for (const [piece, words] of this.unproven.splice(0)) this.listening.onWords(piece, words);
  }

  private async read(clip: Promise<PcmClip>, index: number, heard: HeardLater): Promise<void> {
    const { samples, silent } = await clip;
    if (this.abandoned || this.accidental()) return heard.settle("cut");
    if (silent) return;
    const words = await transcribeAudio(samples);
    const stock = isLikelyHallucination(words);
    // Whisper reads a stock phrase where it hears nothing: the live words, if any, are the better ones.
    if (this.abandoned || (stock && (!isCourtesy(words) || this.spoken.has(index)))) return;
    this.unproven.push([index, words]);
    if (!stock) this.spoken.add(index);
    this.putProven();
  }
}

/**
 * The voice session: one recorder at a time, opened on key press and
 * torn down on hold release, another tap, or an explicit control. Capture
 * starts before Whisper warm-up so speech is never gated on the model load
 * (capture-before-warm-up ordering). Audio exists only in memory and is
 * discarded after transcription (D-13).
 */
class VoiceController {
  private recorder: MicRecorder | null = null;
  private recording: Recording | null = null;
  /** Lets this window's microphone go (./microphone). */
  private release: (() => void) | null = null;
  private levelRaf = 0;
  private sessionToken = 0;

  /** Opens the mic and begins capturing; writes live RMS to liveVoiceLevel. */
  async start(listening: Listening): Promise<void> {
    const token = ++this.sessionToken;
    const release = microphone.claim("dictation");
    // i18n-exempt: not shown (the caller says why dictation did not start)
    if (!release) throw new Error("A call has the microphone");
    const recording = new Recording(listening);
    this.recording = recording;
    const recorder = new MicRecorder();
    recorder.onLimitReached = listening.onLimit;
    recorder.onSound = (sound) => recording.sound(sound);
    recorder.onPiece = (clip) => recording.piece(clip);
    recorder.cuts = () => recording.cuts();
    const analyser = await recorder.start().catch((error: unknown) => {
      release();
      throw error;
    });
    if (token !== this.sessionToken) {
      recorder.stop();
      release();
      return;
    }
    this.recorder = recorder;
    this.release = release;
    recorder.beginCapture();

    const buffer = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (this.recorder !== recorder) return;
      analyser.getByteTimeDomainData(buffer);
      let sumSquares = 0;
      for (const value of buffer) {
        const centered = (value - 128) / 128;
        sumSquares += centered * centered;
      }
      // RMS scaled into a lively 0..1 for the waveform and the character.
      setLiveVoiceLevel(Math.min(1, Math.sqrt(sumSquares / buffer.length) * 4));
      this.levelRaf = requestAnimationFrame(tick);
    };
    this.levelRaf = requestAnimationFrame(tick);
  }

  /**
   * Ends the capture. Settles once every word is in; Whisper may still
   * correct live ones after that. Fails when the last piece could not be
   * transcribed.
   */
  async finish(held = false): Promise<void> {
    // A stop before getUserMedia resolves still cancels the pending start.
    this.sessionToken++;
    const { recorder, recording } = this;
    if (!recorder || !recording) return;
    const clip = recorder.endCapture();
    this.teardown();
    await recording.finish(clip, held);
  }

  /** Drops the capture and every word still coming that no send waits for. */
  abandon(): void {
    this.sessionToken++;
    this.recording?.abandon();
    this.teardown();
  }

  private teardown(): void {
    cancelAnimationFrame(this.levelRaf);
    this.recorder?.stop();
    this.recorder = null;
    this.release?.();
    this.release = null;
    clearLiveVoiceLevel();
  }
}

export const voiceController = new VoiceController();
