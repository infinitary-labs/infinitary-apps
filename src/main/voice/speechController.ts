import type { SpeechResult } from "./macSpeech";

type SpeechOwner = {
  isFocused(): boolean;
  webContents: {
    on(
      event: "did-start-navigation",
      listener: (event: unknown, url: string, inPlace: boolean, mainFrame: boolean) => void,
    ): unknown;
    once(event: "render-process-gone", listener: () => void): unknown;
    removeListener(
      event: "did-start-navigation",
      listener: (event: unknown, url: string, inPlace: boolean, mainFrame: boolean) => void,
    ): unknown;
    removeListener(event: "render-process-gone", listener: () => void): unknown;
  };
  once(event: "blur" | "closed", listener: () => void): unknown;
  removeListener(event: "blur" | "closed", listener: () => void): unknown;
};

type Speaker = {
  say(text: string): Promise<SpeechResult>;
  stop(): void;
};

/** Owns at most one local utterance and stops it with its foreground window. */
export class SpeechController {
  private owner: {
    window: SpeechOwner;
    stop: () => void;
    navigate: (event: unknown, url: string, inPlace: boolean, mainFrame: boolean) => void;
  } | null = null;

  constructor(
    private readonly speaker: Speaker,
    private readonly allowed: () => boolean,
  ) {}

  async speak(window: SpeechOwner, text: string): Promise<SpeechResult> {
    if (!this.allowed() || !window.isFocused()) return "unavailable";
    this.stop();
    const owner = {
      window,
      stop: () => this.stop(),
      navigate: (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
        if (mainFrame && !inPlace) this.stop();
      },
    };
    this.owner = owner;
    window.once("blur", owner.stop);
    window.once("closed", owner.stop);
    window.webContents.on("did-start-navigation", owner.navigate);
    window.webContents.once("render-process-gone", owner.stop);
    try {
      return await this.speaker.say(text);
    } catch {
      return "failed";
    } finally {
      if (this.owner === owner) this.detach();
    }
  }

  stopFor(window: SpeechOwner): void {
    if (this.owner?.window === window) this.stop();
  }

  stop(): void {
    if (!this.owner) return;
    this.detach();
    this.speaker.stop();
  }

  private detach(): void {
    const owner = this.owner;
    this.owner = null;
    owner?.window.removeListener("blur", owner.stop);
    owner?.window.removeListener("closed", owner.stop);
    owner?.window.webContents.removeListener("did-start-navigation", owner.navigate);
    owner?.window.webContents.removeListener("render-process-gone", owner.stop);
  }
}
