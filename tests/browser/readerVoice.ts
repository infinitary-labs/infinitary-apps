/** A speech service with one local English voice; every utterance waits for the test to end it (docs/read-aloud.md). */
export type Spoken = {
  text: string;
  rate: number;
  voice: unknown;
  end: () => void;
  boundary: (at: number) => void;
};

export function standInVoice() {
  const spoken: Spoken[] = [];
  const voices: unknown[] = [];
  let cancels = 0;
  const listeners: Array<() => void> = [];
  class Utterance {
    voice: unknown = null;
    rate = 1;
    onboundary: ((event: { name: string; charIndex: number }) => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    constructor(readonly text: string) {}
  }
  const voice = {
    name: "Stand-in",
    voiceURI: "stand-in",
    lang: "en-US",
    localService: true,
    default: true,
  };
  const service = {
    getVoices: () => voices,
    cancel: () => {
      cancels += 1;
    },
    speak: (utterance: Utterance) =>
      spoken.push({
        text: utterance.text,
        rate: utterance.rate,
        voice: utterance.voice,
        end: () => utterance.onend?.(),
        boundary: (charIndex) => utterance.onboundary?.({ name: "word", charIndex }),
      }),
    addEventListener: (name: string, listener: () => void) => {
      if (name === "voiceschanged") listeners.push(listener);
    },
  };
  voices.push(voice);
  const was = {
    service: Object.getOwnPropertyDescriptor(window, "speechSynthesis"),
    utterance: Object.getOwnPropertyDescriptor(window, "SpeechSynthesisUtterance"),
  };
  Object.defineProperty(window, "speechSynthesis", { value: service, configurable: true });
  Object.defineProperty(window, "SpeechSynthesisUtterance", {
    value: Utterance,
    configurable: true,
  });
  const restore = () => {
    for (const [name, descriptor] of [
      ["speechSynthesis", was.service],
      ["SpeechSynthesisUtterance", was.utterance],
    ] as const)
      if (descriptor) Object.defineProperty(window, name, descriptor);
      else Reflect.deleteProperty(window, name);
  };
  return {
    spoken,
    restore,
    /** How many times the service was told to stop speaking. */
    cancels: () => cancels,
    /** The computer's last local voice goes away. */
    loseVoices: () => {
      voices.length = 0;
      for (const listener of listeners) listener();
    },
    /** A local voice appears again, as an installed voice finishes loading. */
    gainVoices: () => {
      if (!voices.includes(voice)) voices.push(voice);
      for (const listener of listeners) listener();
    },
  };
}
