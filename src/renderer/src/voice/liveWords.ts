import type { HeardWords } from "@shared/voice";
import { mergeFloat32, VOICE_SAMPLE_RATE } from "./voiceInput";
import { listenLive } from "./whisperClient";

/** Sound waiting past this is too far behind the voice for its words to be live. */
const BEHIND_SAMPLES = 10 * VOICE_SAMPLE_RATE;

type LiveWordsEvents = {
  /** Every word of a piece so far; `last` when it holds them all. */
  heard: (piece: number, words: string, last: boolean) => void;
  /** No more live words come in this recording. */
  ended: (why: Extract<HeardWords, { none: unknown }>["none"]) => void;
};

/**
 * Reads a recording's sound along with the voice, a piece at a time
 * (docs/architecture.md section 8, "Words while the person talks"). One
 * request is out at a time and takes all the sound that came in meanwhile,
 * so a slow moment is made up instead of adding to a queue.
 */
export class LiveWords {
  private waiting: Array<{ samples: Float32Array; last: boolean }> = [];
  private piece = 0;
  /** Samples of this piece already sent. */
  private sent = 0;
  private reading = false;
  private stopped = false;

  constructor(private readonly events: LiveWordsEvents) {}

  /** The recording's next sound; `last` ends its piece. */
  push(samples: Float32Array, last: boolean): void {
    if (this.stopped) return;
    this.waiting.push({ samples, last });
    const behind = this.waiting.reduce((sum, { samples }) => sum + samples.length, 0);
    if (behind > BEHIND_SAMPLES) this.end("lost");
    else if (!this.reading) void this.read();
  }

  /** Hears no more, and says nothing of what is still being read. */
  stop(): void {
    this.stopped = true;
    this.waiting = [];
  }

  private end(why: Parameters<LiveWordsEvents["ended"]>[0]): void {
    this.stop();
    this.events.ended(why);
  }

  private async read(): Promise<void> {
    this.reading = true;
    while (this.waiting.length > 0) {
      const end = this.waiting.findIndex(({ last }) => last);
      const last = end >= 0;
      const taken = this.waiting.splice(0, last ? end + 1 : this.waiting.length);
      const audio = mergeFloat32(taken.map(({ samples }) => samples));
      const piece = this.piece;
      const sent = this.sent;
      this.sent = last ? 0 : sent + audio.length;
      if (last) this.piece++;
      const words = await listenLive(audio, sent, last).catch(() => ({ none: "lost" }) as const);
      if (this.stopped) return;
      if ("none" in words) return this.end(words.none);
      this.events.heard(piece, words.text, last);
    }
    this.reading = false;
  }
}
