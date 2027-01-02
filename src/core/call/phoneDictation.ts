import type {
  PhoneDictationAnswer,
  PhoneDictationFailure,
  PhoneDictationView,
} from "@shared/phoneDictation";
import { isAudioSilent, isLikelyHallucination } from "@shared/speechFilter";
import type { RecognizerPlace } from "@shared/voice";
import { RecognizerError } from "@shared/voiceRecognizer";
import { background } from "../background";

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

const failed = (why: PhoneDictationFailure): PhoneDictationAnswer => ({ state: "failed", why });

/**
 * Writes the words of speech a paired phone heard (docs/composer.md, "Words
 * spoken on a phone"). Each piece of sound is answered with its own words and
 * nothing of it is kept: the phone alone tracks a recording.
 */
export class PhoneDictation {
  /** The running download's share, in whole percents. */
  private downloaded: number | undefined;
  /** How often the switch went off: a piece sent before then is not written, though it is on again. */
  private offs = 0;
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
      background.start(
        "ready-phone-dictation",
        this.ready()
          .then(() => (this.deps.enabled() ? this.deps.warmUp() : undefined))
          .catch(() => {}),
      );
    return this.view();
  }

  /** The words of one piece, 16-bit samples as base64, however long the model's download or the helper takes. */
  async piece(pcm: string): Promise<PhoneDictationAnswer> {
    const offs = this.offs;
    const off = () => !this.deps.enabled() || this.offs !== offs;
    try {
      const why = await this.refusal();
      if (why) return failed(why);
      try {
        await this.ready();
      } catch {
        return failed(off() ? "off" : "download");
      }
      if (off()) return failed("off");
      const sound = samplesOf(pcm);
      if (isAudioSilent(sound)) return { state: "words", words: "" };
      const words = (await this.deps.transcribe(sound)).trim();
      if (off()) return failed("off");
      return { state: "words", words: isLikelyHallucination(words) ? "" : words };
    } catch (error) {
      if (off()) return failed("off");
      return failed((error instanceof RecognizerError && error.failure) || "failed");
    }
  }

  /** This computer's Dictation switch changed. */
  switched(): void {
    if (!this.deps.enabled()) this.offs++;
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
