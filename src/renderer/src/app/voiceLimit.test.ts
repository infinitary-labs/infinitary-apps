import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RECORDING_LIMIT_SECONDS } from "../voice/recordingPieces";
import { type Listening, voiceController } from "../voice/voiceController";
import { followDictationKey } from "./dictationKey";
import { useShellStore } from "./store";
import { resetShell, settle } from "./storeTestKit";

/**
 * A long talk through the real dictation key and store (INF-12338's answer,
 * the captain's "can the built-in transcription in infinitary support very
 * very long prompts?"): each finished piece's words land while listening
 * goes on, and the recording guard's stop keeps every word in tap and hold
 * modes (docs/composer.md, "Talking for a long time").
 */

const state = () => useShellStore.getState();

const READY = {
  view: "home" as const,
  dictation: { enabled: true, key: "AltRight" as const },
  voiceSupported: true,
  voiceModelReady: true,
  firstRun: null,
  firstRunSettled: true,
};

let handlers: Record<string, Array<(event: unknown) => void>>;
let listening: Listening | null;
/** Every word of the released recording is in. */
let finish: () => void;
let clock = 0;
let stopKey: () => void;

const fire = (type: "keydown" | "keyup", at: number) => {
  clock = at;
  for (const handler of handlers[type] ?? [])
    handler({ code: "AltRight", key: "Alt", repeat: false, preventDefault() {} });
};
/** A tap: down and up within a tenth of a second. */
const tap = async (at: number) => {
  fire("keydown", at);
  fire("keyup", at + 100);
  await settle();
};

beforeEach(() => {
  handlers = {};
  listening = null;
  vi.stubGlobal("window", {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      handlers[type] ??= [];
      handlers[type].push(handler);
    },
    removeEventListener: () => {},
    infinitary: {
      voice: { micAccess: async () => ({ access: "granted" }) },
      keyboard: { onTaken: () => () => {} },
    },
  });
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(voiceController, "start").mockImplementation(async (opened) => {
    listening = opened;
  });
  vi.spyOn(voiceController, "finish").mockImplementation(
    () => new Promise((resolve) => (finish = resolve)),
  );
  vi.spyOn(voiceController, "abandon").mockImplementation(() => {});
  useShellStore.setState({ ...READY, inputText: "Plan the release:", inputCaret: 17 });
  stopKey = followDictationKey();
});

afterEach(() => {
  stopKey();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetShell();
});

describe("a recording past two minutes", () => {
  it("puts each finished piece's words at the caret while it keeps listening", async () => {
    await tap(0);
    listening?.onWords(0, "first the notes,");
    listening?.onWords(1, "then the build.");

    expect(state()).toMatchObject({
      recording: true,
      inputText: "Plan the release: first the notes, then the build. ",
    });
    await tap(250_000);
    listening?.onWords(2, "Ship it Friday.");
    finish();
    await settle();
    expect(state()).toMatchObject({
      recording: false,
      inputText: "Plan the release: first the notes, then the build. Ship it Friday. ",
    });
  });

  // #2389: words land while the person talks, and Esc still abandons all of them.
  it("takes every landed word back out when the recording is abandoned, and puts the caret back", async () => {
    useShellStore.setState({ inputText: "Plan the release: then rest.", inputCaret: 17 });
    await tap(0);
    listening?.onWords(0, "first the notes,");
    listening?.onWords(1, "then the build.");
    expect(state().inputText).toBe("Plan the release: first the notes, then the build. then rest.");
    state().abandonRecording();
    expect(state()).toMatchObject({
      recording: false,
      inputText: "Plan the release: then rest.",
      inputCaret: 17,
    });
  });

  it("says once its words are in the draft, and not of the next recording", async () => {
    await tap(0);
    expect(state().voiceWordsIn).toBe(false);
    listening?.onWords(0, "first the notes,");
    expect(state().voiceWordsIn).toBe(true);
    await tap(20_000);
    finish();
    await settle();
    await tap(30_000);
    expect(state()).toMatchObject({ recording: true, voiceWordsIn: false });
  });

  it("says a piece it could not transcribe could not be, and keeps listening", async () => {
    await tap(0);
    listening?.onPieceFailed(new Error("whisper failed"));
    expect(state()).toMatchObject({
      recording: true,
      voiceNotice: { kind: "error" },
    });
  });

  it("drops a replaced recording's late pieces", async () => {
    await tap(0);
    const first = listening;
    await tap(1_000);
    await tap(2_000);
    first?.onWords(0, "stale words");
    expect(state().inputText).toBe("Plan the release:");
  });
});

describe("the recording guard", () => {
  it("tap mode: says it stopped, and the press meant as stop opens nothing and drops nothing", async () => {
    await tap(0);
    listening?.onLimit();
    expect(state()).toMatchObject({
      recording: false,
      transcribing: true,
      voiceNotice: { kind: "limit", minutes: RECORDING_LIMIT_SECONDS / 60 },
    });

    // Still talking, the person presses to stop before the last words come back.
    await tap(RECORDING_LIMIT_SECONDS * 1000 + 5_000);
    listening?.onWords(0, "and that is the plan.");
    finish();
    await settle();
    expect(voiceController.start).toHaveBeenCalledTimes(1);
    expect(state()).toMatchObject({
      recording: false,
      inputText: "Plan the release: and that is the plan. ",
    });

    // The press after that starts talking again.
    await tap(RECORDING_LIMIT_SECONDS * 1000 + 60_000);
    expect(state()).toMatchObject({ recording: true, voiceNotice: null });
  });

  it("hold mode: the release ends it, and the next hold talks again", async () => {
    fire("keydown", 0); // Right Option records the moment it goes down.
    await settle();
    listening?.onLimit();
    listening?.onWords(0, "and that is the plan.");
    finish();
    await settle();
    fire("keyup", RECORDING_LIMIT_SECONDS * 1000 + 30_000);
    await settle();
    expect(voiceController.finish).toHaveBeenCalledTimes(1);
    expect(state()).toMatchObject({
      recording: false,
      inputText: "Plan the release: and that is the plan. ",
    });

    fire("keydown", RECORDING_LIMIT_SECONDS * 1000 + 60_000);
    await settle();
    expect(state().recording).toBe(true);
  });
});
