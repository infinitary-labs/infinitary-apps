/**
 * The longest piece of a recording, in seconds. A recording runs past it:
 * each piece is cut off and transcribed while the microphone stays open, so
 * a long talk waits after its stop only for its last piece (docs/composer.md,
 * "Talking for a long time").
 */
export const PIECE_SECONDS = 120;

/** A place a piece may end: this many seconds into it, at a pause this long. */
export interface PauseCut {
  fromSeconds: number;
  pauseMs: number;
}

/**
 * Where a piece ends while nothing earlier is being transcribed, so its words
 * are in the message while the person is still talking. Whisper reads a 30 s
 * window however short the clip is, so a shorter piece costs the same time
 * and hears less around each word. A gap under about 200 ms sits inside a
 * phrase or even a word (the p of "después"), and a cut there makes wrong words
 * on both sides. So a piece waits for a breath first, and takes a shorter
 * pause only from someone who gives none.
 */
export const LIVE_CUTS: readonly PauseCut[] = [
  { fromSeconds: 5, pauseMs: 250 },
  { fromSeconds: 15, pauseMs: 150 },
];

/**
 * The same while an earlier piece is still being transcribed: pieces are read
 * one at a time, so cutting more of them would only put the text further
 * behind the voice. A piece with no pause ends at PIECE_SECONDS.
 */
export const BEHIND_CUTS: readonly PauseCut[] = [{ fromSeconds: 100, pauseMs: 150 }];

/**
 * A runaway guard for a recording left on by mistake, in seconds, never a
 * conversational limit. Twenty minutes of speech is about the main message's
 * 20,000 characters at 150 words a minute.
 */
export const RECORDING_LIMIT_SECONDS = 20 * 60;

/** Frame loudness below which the microphone hears no speech, after the browser's gain control. */
const PAUSE_RMS = 0.01;

/** A PauseCut counted in samples. */
interface SampleCut {
  from: number;
  pause: number;
}

export type PieceVerdict = "listen" | "piece" | "limit";

/**
 * Counts the samples of one recording and says when a piece ends and when
 * the recording reaches its guard. Fed every captured frame in order, before
 * the frame is handed off (handing it off detaches its samples).
 */
export class RecordingPieces {
  private readonly pieceMax: number;
  private readonly limit: number;
  private readonly cuts: { live: SampleCut[]; behind: SampleCut[] };
  private inPiece = 0;
  private inRecording = 0;
  private quietRun = 0;
  private ended = false;

  constructor(
    sampleRate: number,
    seconds = { piece: PIECE_SECONDS, limit: RECORDING_LIMIT_SECONDS },
    cuts = { live: LIVE_CUTS, behind: BEHIND_CUTS },
  ) {
    const inSamples = (cut: PauseCut): SampleCut => ({
      from: Math.round(sampleRate * cut.fromSeconds),
      pause: Math.round((sampleRate * cut.pauseMs) / 1000),
    });
    this.pieceMax = Math.round(sampleRate * seconds.piece);
    this.limit = Math.round(sampleRate * seconds.limit);
    this.cuts = { live: cuts.live.map(inSamples), behind: cuts.behind.map(inSamples) };
  }

  /** Starts a recording whose first piece already holds the pre-roll. */
  begin(preRollSamples: number): void {
    this.inPiece = preRollSamples;
    this.inRecording = preRollSamples;
    this.quietRun = 0;
    this.ended = false;
  }

  /**
   * Counts one frame; after "limit" every later frame is "listen" until the
   * next begin. `behind` says an earlier piece is still being transcribed.
   */
  frame(samples: Float32Array, behind: boolean): PieceVerdict {
    if (this.ended) return "listen";
    this.inPiece += samples.length;
    this.inRecording += samples.length;
    if (this.inRecording >= this.limit) {
      this.ended = true;
      return "limit";
    }
    this.quietRun = rms(samples) < PAUSE_RMS ? this.quietRun + samples.length : 0;
    const cuts = behind ? this.cuts.behind : this.cuts.live;
    const paused = cuts.some((cut) => this.inPiece >= cut.from && this.quietRun >= cut.pause);
    if (!paused && this.inPiece < this.pieceMax) return "listen";
    this.inPiece = 0;
    this.quietRun = 0;
    return "piece";
  }
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}
