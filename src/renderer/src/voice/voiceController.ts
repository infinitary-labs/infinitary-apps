import { clearLiveVoiceLevel, setLiveVoiceLevel } from "./liveVoiceLevel";
import { MicRecorder } from "./micRecorder";
import { microphone } from "./microphone";
import type { PcmClip } from "./pcm.worker";
import { isLikelyHallucination, VOICE_SAMPLE_RATE } from "./voiceInput";
import { transcribeAudio, warmUpWhisper } from "./whisperClient";

/** Short holds are accidental; tap-to-toggle and explicit controls may finish sooner. */
const MIN_CLIP_SECONDS = 0.4;

/** What a recording asks and tells its owner until its words are in. */
export type Listening = {
  /** Whether its words still have a place to go: a newer recording may have replaced it. */
  wanted: () => boolean;
  /** A finished piece's words, in the order they were spoken. */
  onPiece: (text: string) => void;
  /** A piece could not be transcribed, and why; listening goes on. */
  onPieceFailed: (error: unknown) => void;
  /** The recording guard ended capture; finish it like a release. */
  onLimit: () => void;
};

/** One recording, from its start until its words are in. */
type Recording = { listening: Listening; abandoned: boolean };

/**
 * The voice session: one recorder at a time, opened on key press and
 * torn down on hold release, another tap, or an explicit control. Capture
 * starts before Whisper warm-up so speech is never gated on the model load
 * (capture-before-warm-up ordering). Audio exists only in memory and is
 * discarded after transcription (D-13).
 */
class VoiceController {
  private recorder: MicRecorder | null = null;
  /** Lets this window's microphone go (./microphone). */
  private release: (() => void) | null = null;
  private levelRaf = 0;
  private sessionToken = 0;
  /** The newest recording. */
  private recording: Recording | null = null;
  /** The last transcription asked for, an earlier recording's included; null once all are done. */
  private lastPass: Promise<void> | null = null;

  /** Opens the mic and begins capturing; writes live RMS to liveVoiceLevel. */
  async start(listening: Listening): Promise<void> {
    const token = ++this.sessionToken;
    const recording = { listening, abandoned: false };
    this.recording = recording;
    const release = microphone.claim("dictation");
    // i18n-exempt: not shown (the caller says why dictation did not start)
    if (!release) throw new Error("A call has the microphone");
    const recorder = new MicRecorder();
    recorder.onLimitReached = listening.onLimit;
    recorder.onPiece = (clip) => {
      void this.inTurn(() => this.transcribePiece(clip, recording));
    };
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
   * Ends the capture and transcribes. Returns null when the clip was
   * dropped (short hold, silence, or a stock hallucination) or its words
   * are no longer wanted.
   */
  async finish(held = false): Promise<string | null> {
    // A stop before getUserMedia resolves still cancels the pending start.
    this.sessionToken++;
    const { recorder, recording } = this;
    if (!recorder || !recording) return null;
    const clip = recorder.endCapture();
    this.teardown();
    return this.inTurn(() => this.words(clip, recording, held));
  }

  /** Drops the newest recording: its capture, and its words still coming back. */
  abandon(): void {
    this.sessionToken++;
    if (this.recording) this.recording.abandoned = true;
    this.teardown();
  }

  /**
   * Runs a transcription once every one asked for before it is done, so words
   * land in the order they were spoken, an earlier recording's first.
   */
  private inTurn<T>(transcribe: () => Promise<T>): Promise<T> {
    const turn = this.lastPass ? this.lastPass.then(transcribe) : transcribe();
    const done = () => {
      if (this.lastPass === pass) this.lastPass = null;
    };
    const pass: Promise<void> = turn.then(done, done);
    this.lastPass = pass;
    return turn;
  }

  /** A clip's words, or null when it holds none or they are no longer wanted. */
  private async words(
    clip: Promise<PcmClip>,
    recording: Recording,
    held = false,
  ): Promise<string | null> {
    const wanted = () => !recording.abandoned && recording.listening.wanted();
    const { samples, silent } = await clip;
    if (!wanted() || silent) return null;
    if (held && samples.length < VOICE_SAMPLE_RATE * MIN_CLIP_SECONDS) return null;
    const text = await transcribeAudio(samples);
    return wanted() && text && !isLikelyHallucination(text) ? text : null;
  }

  private async transcribePiece(clip: Promise<PcmClip>, recording: Recording): Promise<void> {
    const { listening } = recording;
    try {
      const text = await this.words(clip, recording);
      if (text) listening.onPiece(text);
    } catch (error) {
      if (!recording.abandoned && listening.wanted()) listening.onPieceFailed(error);
    }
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
