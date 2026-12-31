import { clearLiveVoiceLevel, setLiveVoiceLevel } from "./liveVoiceLevel";
import { MicRecorder } from "./micRecorder";
import { microphone } from "./microphone";
import type { PcmClip } from "./pcm.worker";
import { BEHIND_CUTS, FIRST_WORDS_CUTS, type PauseCut } from "./recordingPieces";
import { isCourtesy, isLikelyHallucination, VOICE_SAMPLE_RATE } from "./voiceInput";
import { transcribeAudio, warmUpWhisper } from "./whisperClient";

/** Short holds are accidental; tap-to-toggle and explicit controls may finish sooner. */
const MIN_CLIP_SECONDS = 0.4;

/** What a recording tells its owner, until every piece of it is read. */
export type Listening = {
  /** The words of a piece, counted from 0, in the order they were spoken. A piece may have none. */
  onWords: (piece: number, words: string) => void;
  /** A piece before the last could not be transcribed, and why; listening goes on. */
  onPieceFailed: (error: unknown) => void;
  /** The recording guard ended capture; finish it like a release. */
  onLimit: () => void;
};

/**
 * One recording's pieces on their way to words. Whisper reads them one after
 * another, so their words keep the order they were spoken in.
 */
class Recording {
  private readonly pieces: Array<Promise<void>> = [];
  private unread = 0;
  private held = false;
  private abandoned = false;
  /** A piece had more than a stock phrase, so somebody is talking. */
  private spoken = false;
  /** Courtesies read before that, which a noise alone could have made. */
  private readonly unproven: Array<[piece: number, words: string]> = [];

  constructor(private readonly listening: Listening) {}

  /** Where the next piece may end, by whether Whisper is behind. */
  cuts(): readonly PauseCut[] {
    return this.unread > 0 ? BEHIND_CUTS : FIRST_WORDS_CUTS;
  }

  /** A piece is cut off, and listening goes on whatever comes of it. */
  piece(clip: Promise<PcmClip>): void {
    this.cutOff(clip, (error) => {
      if (!this.abandoned) this.listening.onPieceFailed(error);
    });
  }

  /**
   * The last piece is cut off by a release. Settles once every word is in,
   * and fails when the last piece could not be transcribed.
   */
  async finish(clip: Promise<PcmClip>, held: boolean): Promise<void> {
    this.held = held;
    const failures: unknown[] = [];
    await this.cutOff(clip, (error) => failures.push(error));
    if (failures.length > 0) throw failures[0];
  }

  abandon(): void {
    this.abandoned = true;
  }

  private cutOff(clip: Promise<PcmClip>, failed: (error: unknown) => void): Promise<void> {
    const index = this.pieces.length;
    const earlier = this.pieces.at(-1) ?? Promise.resolve();
    this.unread++;
    const read = earlier
      .then(() => this.read(clip, index))
      .catch(failed)
      .then(() => {
        this.unread--;
      });
    this.pieces.push(read);
    return read;
  }

  /** A hold too short to be meant. Past a cut, a short rest is the end of a long one. */
  private accidental(samples: Float32Array): boolean {
    return (
      this.held && this.pieces.length === 1 && samples.length < VOICE_SAMPLE_RATE * MIN_CLIP_SECONDS
    );
  }

  private async read(clip: Promise<PcmClip>, index: number): Promise<void> {
    const { samples, silent } = await clip;
    if (this.abandoned || silent || this.accidental(samples)) return;
    const words = await transcribeAudio(samples);
    const stock = isLikelyHallucination(words);
    if (this.abandoned || (stock && !isCourtesy(words))) return;
    this.spoken ||= !stock;
    this.unproven.push([index, words]);
    if (!this.spoken) return;
    for (const [piece, said] of this.unproven.splice(0)) this.listening.onWords(piece, said);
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
  /** The latest release's words, while they are still coming in. */
  private finishing: Promise<void> | null = null;
  /** Lets this window's microphone go (./microphone). */
  private release: (() => void) | null = null;
  private levelRaf = 0;
  private sessionToken = 0;

  /** Opens the mic and begins capturing; writes live RMS to liveVoiceLevel. */
  async start(listening: Listening): Promise<void> {
    const token = ++this.sessionToken;
    this.finishing = null;
    const release = microphone.claim("dictation");
    // i18n-exempt: not shown (the caller says why dictation did not start)
    if (!release) throw new Error("A call has the microphone");
    // A newer recording drops the words an earlier one is still waiting for.
    this.recording?.abandon();
    const recording = new Recording(listening);
    this.recording = recording;
    const recorder = new MicRecorder();
    recorder.onLimitReached = listening.onLimit;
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
    // Warm the model in the background; the worker queues init before any
    // transcribe, so the load overlaps with the user talking.
    void warmUpWhisper().catch(() => {});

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
   * Ends the capture. Settles once every word is in, and fails when the
   * last piece could not be transcribed. Asked again meanwhile, as a send
   * right after the release does, it waits for the same words.
   */
  finish(held = false): Promise<void> {
    // A stop before getUserMedia resolves still cancels the pending start.
    this.sessionToken++;
    const { recorder, recording } = this;
    if (recorder && recording) {
      const clip = recorder.endCapture();
      this.teardown();
      this.finishing = recording.finish(clip, held);
    }
    return this.finishing ?? Promise.resolve();
  }

  /** Drops the capture and every word of it still coming. */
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
