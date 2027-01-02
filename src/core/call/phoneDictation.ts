import type {
  PhoneDictationAnswer,
  PhoneDictationFailure,
  PhoneDictationPiece,
  PhoneDictationView,
} from "@shared/phoneDictation";
import { isAudioSilent, isLikelyHallucination } from "@shared/speechFilter";
import type { RecognizerPlace } from "@shared/voice";
import { RecognizerError, WHISPER_SAMPLE_RATE } from "@shared/voiceRecognizer";

/** How long a recording nothing is asked of stays: a phone back later still holds the sound of each piece without words. */
const IDLE_MS = 10 * 60_000;

/** The unwritten sound kept for one phone, about 77 MB, while a first download runs; the phone sends the rest again. */
const PHONE_SOUND_MAX_SAMPLES = 20 * 60 * WHISPER_SAMPLE_RATE;

export type PhoneDictationDeps = {
  /** This computer's Dictation switch, as last saved. */
  enabled(): boolean;
  /** Where this computer transcribes; only `helper` needs no window. */
  place(): Promise<RecognizerPlace>;
  modelReady(): Promise<boolean>;
  /** Downloads the missing model; asked while one runs, it joins that one. */
  ensureModel(): Promise<void>;
  warmUp(): Promise<void>;
  transcribe(sound: Float32Array): Promise<string>;
  /** Tells the views how this computer's dictation for a phone stands. */
  tell(view: PhoneDictationView): void;
};

type Piece = {
  /** Gone once its words are written. */
  sound: Float32Array | undefined;
  words: string | undefined;
  answer: Promise<PhoneDictationAnswer>;
  settle(answer: PhoneDictationAnswer): void;
};

type Recording = {
  phone: string;
  from: number;
  pieces: Map<number, Piece>;
  writing: boolean;
  ended: boolean;
  idle: ReturnType<typeof setTimeout> | undefined;
};

const failed = (why: PhoneDictationFailure): PhoneDictationAnswer => ({ state: "failed", why });

/**
 * Writes the words of speech a paired phone heard (docs/composer.md, "Words
 * spoken on a phone"). A recording comes in numbered pieces, and the number is
 * the whole protocol: a piece sent again after a lost connection joins the one
 * already here, so it is written once and answered the same; pieces are
 * written in their order, each only after every one before it has its words;
 * and one that fails is not kept, so sending it again tries it again.
 * Everything is in memory alone.
 */
export class PhoneDictation {
  private readonly recordings = new Map<string, Recording>();
  /** The running download's share, in whole percents. */
  private downloaded: number | undefined;
  private telling: Promise<void> = Promise.resolve();
  private told = "";

  constructor(private readonly deps: PhoneDictationDeps) {}

  async view(): Promise<PhoneDictationView> {
    const ready = await this.deps.modelReady();
    const model = {
      ready,
      ...(!ready && this.downloaded !== undefined ? { fraction: this.downloaded / 100 } : {}),
    };
    const why = await this.refusal();
    return why ? { offered: false, why, model } : { offered: true, model };
  }

  /** The phone's microphone opened: what its first piece waits for starts now. */
  async start(): Promise<PhoneDictationView> {
    if (!(await this.refusal()))
      // Its first piece meets the same failure and answers it.
      void this.ready()
        .then(() => (this.deps.enabled() ? this.deps.warmUp() : undefined))
        .catch(() => {});
    return this.view();
  }

  piece(phone: string, sent: PhoneDictationPiece): Promise<PhoneDictationAnswer> {
    if (!this.deps.enabled()) return Promise.resolve(failed("off"));
    const recording = this.recording(phone, sent.recording);
    if (sent.from > recording.from) {
      recording.from = sent.from;
      for (const [number, piece] of recording.pieces) {
        if (number >= sent.from) continue;
        recording.pieces.delete(number);
        piece.settle(failed("ended"));
      }
    }
    if (recording.ended || sent.piece < recording.from) return Promise.resolve(failed("ended"));
    let piece = recording.pieces.get(sent.piece);
    if (!piece) {
      const sound = samplesOf(sent.pcm);
      // The piece due is always taken: every later one held here waits for it.
      const due = sent.piece === this.due(recording);
      if (!due && this.held(phone) + sound.length > PHONE_SOUND_MAX_SAMPLES)
        return Promise.resolve(failed("full"));
      let settle: Piece["settle"] = () => {};
      const answer = new Promise<PhoneDictationAnswer>((resolve) => {
        settle = resolve;
      });
      piece = { sound, words: undefined, answer, settle };
      recording.pieces.set(sent.piece, piece);
    }
    void this.write(sent.recording, recording);
    return piece.answer;
  }

  /** Forgets a recording's sound and words; a piece of it still on its way is refused. */
  end(phone: string, id: string): void {
    const recording = this.recording(phone, id);
    recording.ended = true;
    this.fail(recording, "ended");
    recording.pieces.clear();
  }

  /** This computer's Dictation switch changed: Off forgets everything a phone sent. */
  switched(): void {
    if (!this.deps.enabled())
      for (const [key, recording] of this.recordings) this.forget(key, recording, "off");
    this.tell();
  }

  /** A download of the speech model moved, or with no share ended, whoever asked for it. */
  download(fraction: number | undefined): void {
    const percent = fraction === undefined ? undefined : Math.floor(fraction * 100);
    if (percent === this.downloaded) return;
    this.downloaded = percent;
    this.tell();
  }

  private async refusal(): Promise<"off" | "unable" | undefined> {
    if (!this.deps.enabled()) return "off";
    return (await this.deps.place()) === "helper" ? undefined : "unable";
  }

  private async ready(): Promise<void> {
    if (!(await this.deps.modelReady())) await this.deps.ensureModel();
  }

  private recording(phone: string, id: string): Recording {
    const key = `${phone} ${id}`;
    let recording = this.recordings.get(key);
    if (!recording) {
      recording = {
        phone,
        from: 0,
        pieces: new Map(),
        writing: false,
        ended: false,
        idle: undefined,
      };
      this.recordings.set(key, recording);
    }
    this.rest(key, recording);
    return recording;
  }

  /** Counts a recording's idle time anew; one being written is not idle. */
  private rest(key: string, recording: Recording): void {
    clearTimeout(recording.idle);
    recording.idle = undefined;
    if (recording.writing) return;
    recording.idle = setTimeout(() => this.forget(key, recording, "failed"), IDLE_MS);
    recording.idle.unref?.();
  }

  private forget(key: string, recording: Recording, why: PhoneDictationFailure): void {
    clearTimeout(recording.idle);
    this.fail(recording, why);
    if (this.recordings.get(key) === recording) this.recordings.delete(key);
  }

  /** Answers every piece still without words and keeps none of them, so each sent again is tried again. */
  private fail(recording: Recording, why: PhoneDictationFailure): void {
    for (const [number, piece] of recording.pieces) {
      if (piece.words !== undefined) continue;
      recording.pieces.delete(number);
      piece.settle(failed(why));
    }
  }

  private held(phone: string): number {
    let samples = 0;
    for (const recording of this.recordings.values())
      if (recording.phone === phone)
        for (const piece of recording.pieces.values()) samples += piece.sound?.length ?? 0;
    return samples;
  }

  /** The first piece without words, here yet or not. */
  private due(recording: Recording): number {
    let number = recording.from;
    while (recording.pieces.get(number)?.words !== undefined) number++;
    return number;
  }

  private async write(id: string, recording: Recording): Promise<void> {
    if (recording.writing) return;
    recording.writing = true;
    const key = `${recording.phone} ${id}`;
    this.rest(key, recording);
    const due = () => recording.pieces.get(this.due(recording));
    for (let piece = due(); piece; piece = due()) {
      const answer = await this.written(piece);
      // Forgotten while it was written: its answer is already given.
      if (![...recording.pieces.values()].includes(piece)) continue;
      if (answer.state === "words") {
        piece.words = answer.words;
        piece.sound = undefined;
        piece.settle(answer);
      } else this.fail(recording, answer.why);
    }
    recording.writing = false;
    if (this.recordings.get(key) === recording) this.rest(key, recording);
  }

  private async written(piece: Piece): Promise<PhoneDictationAnswer> {
    try {
      const why = await this.refusal();
      if (why) return failed(why);
      try {
        await this.ready();
      } catch {
        return failed(this.deps.enabled() ? "download" : "off");
      }
      const sound = piece.sound;
      // Forgotten or switched off during the download.
      if (!sound || !this.deps.enabled()) return failed("off");
      if (isAudioSilent(sound)) return { state: "words", words: "" };
      const words = (await this.deps.transcribe(sound)).trim();
      if (!this.deps.enabled()) return failed("off");
      return { state: "words", words: isLikelyHallucination(words) ? "" : words };
    } catch (error) {
      if (!this.deps.enabled()) return failed("off");
      return failed((error instanceof RecognizerError && error.failure) || "failed");
    }
  }

  /** One at a time, so a view never hears an older state after a newer one. */
  private tell(): void {
    this.telling = this.telling
      .then(async () => {
        const view = await this.view();
        const words = JSON.stringify(view);
        if (words === this.told) return;
        this.told = words;
        this.deps.tell(view);
      })
      .catch(() => {});
  }
}

/** 16-bit samples as the recognizer takes them. */
function samplesOf(pcm: string): Float32Array {
  const bytes = Buffer.from(pcm, "base64");
  const sound = new Float32Array(Math.floor(bytes.length / 2));
  for (let at = 0; at < sound.length; at++) sound[at] = bytes.readInt16LE(at * 2) / 32_768;
  return sound;
}
