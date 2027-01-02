import * as m from "@shared/i18n/messages.generated";
import type { MainDraft } from "@shared/overlayDraft";
import { RecognizerError } from "@shared/voiceRecognizer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mainDestination } from "../attachments/destinations";
import { giveFiles } from "../attachments/intake";
import { offerDictationField } from "../voice/dictationFields";
import { voiceController } from "../voice/voiceController";
import { TRANSCRIBE_FAILED } from "./composer";
import { followOverlayLending, mainDraftOf } from "./lendDraft";
import { useShellStore } from "./store";
import { card, DECIDE, pressesGoAtOnce, resetShell, settle } from "./storeTestKit";
import { holdsUnsentWords } from "./unsentWords";
import { VOICE_MODEL_DOWNLOAD_FAILED, voiceNoticeField } from "./voice";

/**
 * Talking to the first mate (docs/composer.md, "Voice"): the voice model's
 * one-time download, and what a released, abandoned or sent recording does
 * to the message box. Guardrails for INF-2625's renderer piece, which moves
 * this code out of store.ts: they hold what a person sees before and after
 * the move.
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetShell();
});

describe('the voice model\'s download (docs/composer.md, "Voice")', () => {
  let ensureModel: ReturnType<typeof vi.fn>;
  let finishDownload: { resolve: () => void; reject: (error: Error) => void };

  beforeEach(() => {
    ensureModel = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finishDownload = { resolve, reject };
        }),
    );
    vi.stubGlobal("window", { infinitary: { voice: { ensureModel } } });
    useShellStore.setState({ ...READY, voiceModelReady: false });
  });

  it("asks before the first download, and a hold while it downloads keeps showing its progress", () => {
    state().startRecording();
    expect(state()).toMatchObject({ recording: false, voiceNotice: { kind: "consent" } });

    state().startVoiceDownload();
    expect(state().voiceNotice).toEqual({ kind: "download", fraction: 0 });
    state().startRecording();
    expect(state()).toMatchObject({
      recording: false,
      voiceNotice: { kind: "download", fraction: 0 },
    });
  });

  it("takes the notice down once the model is here", async () => {
    state().startVoiceDownload();
    expect(ensureModel).toHaveBeenCalledTimes(1);
    finishDownload.resolve();
    await settle();
    expect(state()).toMatchObject({ voiceModelReady: true, voiceNotice: null });
  });

  it("says a failed download failed, unless dictation was turned off meanwhile", async () => {
    state().startVoiceDownload();
    finishDownload.reject(new Error("offline"));
    await settle();
    expect(state()).toMatchObject({
      voiceModelReady: false,
      voiceNotice: { kind: "error", message: VOICE_MODEL_DOWNLOAD_FAILED },
    });

    state().startVoiceDownload();
    useShellStore.setState({ dictation: { enabled: false, key: "AltRight" } });
    finishDownload.reject(new Error("offline"));
    await settle();
    expect(state().voiceNotice).toEqual({ kind: "download", fraction: 0 });
  });

  it("downloads nothing while dictation is off", () => {
    useShellStore.setState({ dictation: { enabled: false, key: "AltRight" } });
    state().startVoiceDownload();
    expect(ensureModel).not.toHaveBeenCalled();
    expect(state().voiceNotice).toBeNull();
  });
});

describe('a recording that ends (docs/composer.md, "Voice")', () => {
  let finish: ReturnType<typeof vi.spyOn>;
  let transcribed: { resolve: (text: string | null) => void; reject: (error: Error) => void };
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    send = vi.fn(async () => ({ ok: true as const }));
    vi.stubGlobal("window", {
      infinitary: {
        voice: { micAccess: async () => ({ access: "granted" }) },
        conversation: { send },
      },
    });
    vi.spyOn(voiceController, "start").mockResolvedValue(undefined);
    finish = vi.spyOn(voiceController, "finish").mockImplementation(
      () =>
        new Promise<string | null>((resolve, reject) => {
          transcribed = { resolve, reject };
        }),
    );
    vi.spyOn(voiceController, "abandon").mockImplementation(() => {});
    useShellStore.setState(READY);
  });

  /** Starts a recording the way a held key does, its microphone open. */
  const record = async () => {
    state().startRecording();
    await settle();
    expect(state().recording).toBe(true);
  };

  it("puts a released recording's words at the caret and gives the box focus", async () => {
    useShellStore.setState({ inputText: "Fix the  please", inputCaret: 8, focusRequest: 4 });
    await record();

    state().acceptRecording(true);
    expect(finish).toHaveBeenCalledWith(true);
    // The box takes focus as the recording ends, so the next key reaches it (#1129).
    expect(state()).toMatchObject({ recording: false, transcribing: true, focusRequest: 5 });
    transcribed.resolve("reply row");
    await settle();

    expect(state()).toMatchObject({
      transcribing: false,
      inputText: "Fix the reply row please",
      inputCaret: 17,
      focusRequest: 6,
      focusCaret: { request: 6, at: 17 },
    });
    expect(send).not.toHaveBeenCalled();
  });

  // Intent (#3530): an update never restarts the app while a dictation records
  // or its words are not yet safe, so each stage counts as words not yet sent.
  it("holds an update from the hold until its words are sent or the recording is abandoned", async () => {
    expect(holdsUnsentWords(state())).toBe(false);
    await record();
    expect(holdsUnsentWords(state())).toBe(true);
    state().acceptRecording();
    expect(holdsUnsentWords(state())).toBe(true);
    transcribed.resolve("fix the reply row");
    await settle();
    expect(state()).toMatchObject({ transcribing: false, inputText: "fix the reply row " });
    expect(holdsUnsentWords(state())).toBe(true);
    state().submit();
    await settle();
    expect(send).toHaveBeenCalledWith("fix the reply row");
    expect(holdsUnsentWords(state())).toBe(false);

    await record();
    state().abandonRecording();
    expect(holdsUnsentWords(state())).toBe(false);
  });

  it("says a recording it could not transcribe could not be, and keeps what was typed", async () => {
    useShellStore.setState({ inputText: "keep this" });
    await record();

    state().acceptRecording();
    transcribed.reject(new Error("whisper failed"));
    await settle();

    expect(state()).toMatchObject({
      transcribing: false,
      inputText: "keep this",
      voiceNotice: { kind: "error", message: TRANSCRIBE_FAILED },
    });
  });

  // #1503: a graphics card too small for the speech model showed only that
  // the recording could not be transcribed, so nobody could tell why.
  it("says the graphics card lacks the memory when that is why a recording has no words", async () => {
    await record();

    state().acceptRecording();
    transcribed.reject(new RecognizerError("graphics-memory", "graphics-memory"));
    await settle();

    expect(state()).toMatchObject({
      transcribing: false,
      voiceNotice: { kind: "error", message: m.shellTranscribeGraphicsMemory() },
    });
    expect(m.shellTranscribeGraphicsMemory()).not.toBe(TRANSCRIBE_FAILED);
  });

  // #1366, #1545: a card that cannot run the speech model at all showed the same bare line.
  it("says the graphics card cannot run dictation when that is why a recording has no words", async () => {
    await record();

    state().acceptRecording();
    transcribed.reject(new RecognizerError("graphics-f16", "graphics-f16"));
    await settle();

    expect(state()).toMatchObject({
      transcribing: false,
      voiceNotice: {
        kind: "error",
        message: "Dictation cannot run on this computer's graphics card. You can still type.",
      },
    });
  });

  it("drops the words of a recording that a newer one replaced", async () => {
    await record();
    state().acceptRecording();
    const first = transcribed;
    await record();

    first.resolve("old words");
    await settle();

    expect(state()).toMatchObject({ recording: true, inputText: "" });
  });

  // INF-3307's audit, row 11: abandoning a second recording while the first
  // transcribed left the box saying Transcribing, with nothing to clear it.
  it("stops saying Transcribing once a newer recording replaces one, even when that one is abandoned", async () => {
    await record();
    state().acceptRecording();
    const first = transcribed;
    await record();

    state().abandonRecording();
    first.resolve("old words");
    await settle();

    expect(state()).toMatchObject({ recording: false, transcribing: false, inputText: "" });
  });

  it("abandons a recording without a word reaching the box", async () => {
    useShellStore.setState({ inputText: "typed" });
    await record();

    state().abandonRecording();

    expect(voiceController.abandon).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ recording: false, transcribing: false, inputText: "typed" });
  });

  it("sends straight from a recording: its words join what was typed, then the turn leaves", async () => {
    useShellStore.setState({ inputText: "Look at", inputCaret: 7 });
    await record();

    state().submit();
    expect(state()).toMatchObject({ recording: false, transcribing: true });
    transcribed.resolve("the failing check");
    await settle();

    expect(send).toHaveBeenCalledWith("Look at the failing check");
    expect(state()).toMatchObject({ transcribing: false, inputText: "" });
  });

  it("sends nothing when a recording sent straight away cannot be transcribed", async () => {
    useShellStore.setState({ inputText: "Look at" });
    await record();

    state().submit();
    transcribed.reject(new Error("whisper failed"));
    await settle();

    expect(send).not.toHaveBeenCalled();
    expect(state()).toMatchObject({
      transcribing: false,
      inputText: "Look at",
      voiceNotice: { kind: "error", message: TRANSCRIBE_FAILED },
    });
  });
});

// #1129, "let me press Enter while dictation is still transcribing. The message
// would then send by itself as soon as transcription finishes": what the waiting
// send says, and what drops it (docs/composer.md, "Enter while the words come
// back"). The keys and the box are the journey voice-send-after-words.spec.ts.
describe("Enter while the words come back", () => {
  let recordings: { resolve: (text: string | null) => void; reject: (error: Error) => void }[];
  let listeners: Parameters<typeof voiceController.start>[0][];
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    recordings = [];
    listeners = [];
    send = vi.fn(async () => ({ ok: true as const }));
    vi.stubGlobal("window", {
      infinitary: {
        voice: { micAccess: async () => ({ access: "granted" }) },
        conversation: { send },
      },
    });
    vi.spyOn(voiceController, "start").mockImplementation(async (listener) => {
      listeners.push(listener);
    });
    vi.spyOn(voiceController, "finish").mockImplementation(
      () =>
        new Promise<string | null>((resolve, reject) => {
          recordings.push({ resolve, reject });
        }),
    );
    vi.spyOn(voiceController, "abandon").mockImplementation(() => {});
    useShellStore.setState({ ...READY, inputText: "Look at", inputCaret: 7 });
  });

  /** Talks and lets go, as a held key does; the words are still to come. */
  const dictate = async () => {
    state().startRecording();
    await settle();
    state().acceptRecording(true);
    expect(state()).toMatchObject({ recording: false, transcribing: true });
  };

  /** The recording's words come back, or null when it held none. */
  const wordsLand = async (recording: number, text: string | null) => {
    recordings[recording]?.resolve(text);
    await settle();
  };

  it("points the message at the card shown when Enter was pressed, whatever is shown once it goes", async () => {
    useShellStore.setState({
      cards: [
        card({ id: "card-checks", status: "ready", createdAt: 1 }),
        card({ id: "card-release", status: "ready", createdAt: 2 }),
      ],
    });
    state().focusCard("card-checks");
    await dictate();
    state().submit();
    state().focusCard("card-release");
    await wordsLand(0, "the failing check");

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Look at the failing check", visibleCardId: "card-checks" }),
    );
  });

  it("sends nothing when the words cannot be transcribed, nor by itself with the next ones", async () => {
    await dictate();
    state().submit();
    recordings[0]?.reject(new Error("whisper failed"));
    await settle();
    // A send left waiting would keep the box saying it sends, with Submit dimmed.
    expect(state()).toMatchObject({
      inputText: "Look at",
      queuedSend: null,
      voiceNotice: { kind: "error", message: TRANSCRIBE_FAILED },
    });

    await dictate();
    await wordsLand(1, "the failing check");
    expect(state().inputText).toBe("Look at the failing check ");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a message that lost a piece of a long recording", async () => {
    await dictate();
    state().submit();
    listeners[0]?.onPieceFailed(new Error("whisper failed"));
    await wordsLand(0, "the failing check");

    expect(state()).toMatchObject({
      inputText: "Look at the failing check ",
      voiceNotice: { kind: "error", message: TRANSCRIBE_FAILED },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a long recording whose last piece is silent, with the words that landed before it", async () => {
    await dictate();
    state().submit();
    listeners[0]?.onPiece("the failing check");
    await wordsLand(0, null);

    expect(send).toHaveBeenCalledWith("Look at the failing check");
    expect(state().voiceNotice).toBeNull();
  });

  it("says nothing about a silent recording that no message waited for", async () => {
    await dictate();
    await wordsLand(0, null);

    expect(state()).toMatchObject({ inputText: "Look at", voiceNotice: null });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a message whose draft was edited after Enter", async () => {
    await dictate();
    state().submit();
    state().setInputText("Look again at");
    state().setInputCaret(13);
    await wordsLand(0, "the failing check");

    expect(state().inputText).toBe("Look again at the failing check ");
    expect(send).not.toHaveBeenCalled();
  });

  // The maintainer's answer on #3149: "pictures and files added while it waits still go with it".
  it("goes once, with a file added while it waited, when that file is read after the words came in", async () => {
    let read = () => {};
    const reading = new Promise<void>((resolve) => {
      read = resolve;
    });
    await dictate();
    state().submit();
    const given = giveFiles(
      mainDestination(
        () => null,
        () => false,
      ),
      [new File(["3 tests failed"], "checks.txt")],
      {
        dropped: async () => {
          await reading;
          return { kind: "no-path" };
        },
      },
    );
    await wordsLand(0, "the failing check");
    expect(send).not.toHaveBeenCalled();

    read();
    await given;
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Look at the failing check",
        files: [{ text: "3 tests failed", name: "checks.txt" }],
      }),
    );
  });

  /** The card overlay's box beside this window: what it hands back, and the words kept from it. */
  const overlayBox = () => {
    const box: {
      ask: (ask: number) => void;
      handBack: Parameters<typeof window.infinitary.cardOverlay.onHandBack>[0];
      tellKept: () => void;
      kept: MainDraft | null;
    } = { ask: () => {}, handBack: () => {}, tellKept: () => {}, kept: null };
    vi.stubGlobal("window", {
      infinitary: {
        ...window.infinitary,
        cardOverlay: {
          onLendAsk: (listener: typeof box.ask) => {
            box.ask = listener;
          },
          onHandBack: (listener: typeof box.handBack) => {
            box.handBack = listener;
          },
          onKept: (listener: typeof box.tellKept) => {
            box.tellKept = listener;
          },
          lend: async () => ({ ok: true }),
          takeKept: async () => box.kept,
        },
      },
    });
    followOverlayLending(useShellStore.getState, useShellStore.setState);
    return box;
  };

  // The same answer: a waiting message "does not go after Esc, an edit or a failed transcription".
  it("keeps a message whose draft came back from the card overlay with other words", async () => {
    const box = overlayBox();
    await dictate();
    state().submit();
    box.ask(1);
    box.handBack({ ask: 1, draft: { ...mainDraftOf(state()), text: "Look again at" } });
    await wordsLand(0, "the failing check");

    expect(state().inputText).toBe("Look again at the failing check ");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a message that words kept from the card overlay joined in an empty box", async () => {
    useShellStore.setState({ inputText: "", inputCaret: null });
    const box = overlayBox();
    await dictate();
    state().submit();
    box.kept = { ...mainDraftOf(state()), text: "Ask about Friday" };
    box.tellKept();
    await settle();
    await wordsLand(0, "the failing check");

    expect(state().inputText).toBe("Ask about Friday the failing check ");
    expect(send).not.toHaveBeenCalled();
  });

  // The same answer: words put back in the box are an edit nobody pressed Enter for there.
  it("keeps a message that an earlier one, refused, came back beside", async () => {
    let refuse = (_error: Error) => {};
    send.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    state().submit();
    await dictate();
    state().submit();
    refuse(new Error("no room"));
    await settle();
    expect(state().inputText).toBe("Look at");
    await wordsLand(0, "the failing check");

    expect(state().inputText).toBe("Look at the failing check ");
    expect(send).toHaveBeenCalledExactlyOnceWith("Look at");
  });

  /** A card's choice, made with `words` in its field, is refused once its question is gone and a message waits. */
  const refusedCard = async (words: string) => {
    let refuse = (_answer: { refusal: string }) => {};
    const act = () =>
      new Promise((resolve) => {
        refuse = resolve;
      });
    vi.stubGlobal("window", {
      infinitary: { ...window.infinitary, cards: { act }, app: { fence: async () => {} } },
    });
    pressesGoAtOnce();
    state().applyCards([
      card({ id: "venue", status: "ready", lifecycleId: "opening-1", actions: DECIDE }),
    ]);
    state().setReplyDraft("venue", words);
    const pressed = state().actOnCard("venue", "go", "chrome", undefined, async () => undefined);
    await dictate();
    state().submit();
    state().applyCards([]);
    refuse({ refusal: "This card closed." });
    await pressed;
  };

  it("keeps a message that a refused card's words came back in front of", async () => {
    await refusedCard("Ask for the terrace");
    expect(state().inputText).toBe("Ask for the terrace\n\nLook at");
    await wordsLand(0, "the failing check");

    expect(state().inputText).toBe("Ask for the terrace\n\nLook at the failing check ");
    expect(send).not.toHaveBeenCalled();
  });

  it("still sends when a refused card had nothing to put back", async () => {
    await refusedCard("");
    await wordsLand(0, "the failing check");

    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: "Look at the failing check" }),
    );
  });

  // The maintainer's review of #3149: the words of a recording Enter was pressed
  // for are kept when another starts. "They still land in the message box and wait
  // there for Enter, also when the new recording is in a card's reply."
  describe("and another recording starts first", () => {
    const insert = vi.fn();
    let withdraw: () => void;
    let focusReply: () => void;

    beforeEach(() => {
      const reply = { tagName: "TEXTAREA" };
      insert.mockReset();
      withdraw = offerDictationField({ element: () => reply as unknown as HTMLElement, insert });
      vi.stubGlobal("document", { activeElement: null });
      focusReply = () => vi.stubGlobal("document", { activeElement: reply });
    });

    afterEach(() => withdraw());

    it("keeps a message a newer recording talks on in", async () => {
      await dictate();
      state().submit();
      await dictate();
      await wordsLand(0, "the failing check");
      await wordsLand(1, "and the docs");

      expect(state().inputText).toBe("Look at the failing check and the docs ");
      expect(send).not.toHaveBeenCalled();
    });

    it("sends both recordings' words as one message when Enter comes again", async () => {
      await dictate();
      state().submit();
      await dictate();
      state().submit();
      await wordsLand(0, "the failing check");
      expect(send).not.toHaveBeenCalled();
      await wordsLand(1, "and the docs");

      expect(send).toHaveBeenCalledExactlyOnceWith("Look at the failing check and the docs");
    });

    it("sends the first recording's words when Enter comes again after the newer one is abandoned", async () => {
      await dictate();
      state().submit();
      state().startRecording();
      await settle();
      state().abandonRecording();
      state().submit();
      await wordsLand(0, "the failing check");

      expect(send).toHaveBeenCalledExactlyOnceWith("Look at the failing check");
    });

    // Intent (#3530, #1129): an update never restarts the app on words a message still waits for.
    it("holds an update until the first recording's words are in, once the newer one is abandoned", async () => {
      useShellStore.setState({ inputText: "", inputCaret: 0 });
      await dictate();
      state().submit();
      state().startRecording();
      await settle();
      state().abandonRecording();
      expect(state()).toMatchObject({ recording: false, transcribing: false, inputText: "" });
      expect(holdsUnsentWords(state())).toBe(true);

      await wordsLand(0, "the failing check");
      expect(state().inputText).toBe("the failing check ");
      expect(holdsUnsentWords(state())).toBe(true);
    });

    it("leaves the first recording alone when the newer one is abandoned before its microphone opens", async () => {
      await dictate();
      state().submit();
      state().startRecording();
      state().abandonRecording();
      await settle();

      expect(voiceController.abandon).not.toHaveBeenCalled();
      expect(state().recording).toBe(false);
    });

    it("lands the words in the message box while a card's reply takes the newer ones", async () => {
      await dictate();
      state().submit();
      focusReply();
      await dictate();
      const { focusRequest } = state();
      await wordsLand(0, "the failing check");
      // The reply keeps the focus, so its own Enter never sends the message.
      expect(state()).toMatchObject({ inputText: "Look at the failing check ", focusRequest });
      expect(insert).not.toHaveBeenCalled();
      await wordsLand(1, "keep the queue");

      expect(insert).toHaveBeenCalledExactlyOnceWith("keep the queue");
      expect(state().inputText).toBe("Look at the failing check ");
      expect(send).not.toHaveBeenCalled();
    });

    it("waits for the words again when Enter comes back to the box, and lets the reply's recording go on", async () => {
      await dictate();
      state().submit();
      focusReply();
      state().startRecording();
      await settle();
      state().submit();
      expect(state().recording).toBe(true);
      expect(send).not.toHaveBeenCalled();
      await wordsLand(0, "the failing check");

      expect(send).toHaveBeenCalledExactlyOnceWith("Look at the failing check");
      expect(state().recording).toBe(true);
    });

    it("still sends when the reply's recording heard nothing", async () => {
      await dictate();
      state().submit();
      focusReply();
      await dictate();
      state().submit();
      await wordsLand(1, null);
      expect(state().voiceNotice).toBeNull();
      await wordsLand(0, "the failing check");

      expect(send).toHaveBeenCalledExactlyOnceWith("Look at the failing check");
    });

    it("keeps the message when the card leaves and its recording goes on in the box", async () => {
      await dictate();
      state().submit();
      focusReply();
      state().startRecording();
      await settle();
      state().submit();
      const { voiceField } = state();
      if (voiceField) state().dropVoiceField(voiceField);
      await wordsLand(0, "the failing check");

      expect(state()).toMatchObject({ recording: true, inputText: "Look at the failing check " });
      expect(send).not.toHaveBeenCalled();
    });

    it("keeps the message when the card leaves before the reply's words are in", async () => {
      await dictate();
      state().submit();
      focusReply();
      await dictate();
      state().submit();
      const { voiceField } = state();
      if (voiceField) state().dropVoiceField(voiceField);
      await wordsLand(0, "the failing check");
      await wordsLand(1, "keep the queue");

      expect(state().inputText).toBe("Look at the failing check keep the queue ");
      expect(send).not.toHaveBeenCalled();
    });

    it("says under the message box that its words could not be transcribed, not under the reply", async () => {
      await dictate();
      state().submit();
      focusReply();
      await dictate();
      recordings[0]?.reject(new Error("whisper failed"));
      await settle();

      expect(state().voiceNotice).toMatchObject({ kind: "error", message: TRANSCRIBE_FAILED });
      expect(voiceNoticeField(state())).toBeNull();
      expect(state().inputText).toBe("Look at");
    });
  });

  it("sends nothing once dictation is turned off", async () => {
    await dictate();
    state().submit();
    state().applyDictation({ enabled: false, key: "AltRight" });
    await wordsLand(0, "the failing check");

    expect(state()).toMatchObject({
      transcribing: false,
      queuedSend: null,
      inputText: "Look at",
    });
    expect(send).not.toHaveBeenCalled();
  });
});

// INF-5369's approved plan, piece 2: the dictation key writes into whichever
// field has focus, and the main message when none does (docs/composer.md,
// "Where the words go"). A card's reply stands for every such field here.
describe("a recording into the field that has focus", () => {
  let transcribed: { resolve: (text: string | null) => void };
  const reply = { tagName: "TEXTAREA" };
  const insert = vi.fn();
  let withdraw: () => void;

  beforeEach(() => {
    vi.stubGlobal("window", {
      infinitary: { voice: { micAccess: async () => ({ access: "granted" }) } },
    });
    vi.stubGlobal("document", { activeElement: reply });
    vi.spyOn(voiceController, "start").mockResolvedValue(undefined);
    vi.spyOn(voiceController, "finish").mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          transcribed = { resolve };
        }),
    );
    insert.mockReset();
    withdraw = offerDictationField({ element: () => reply as unknown as HTMLElement, insert });
    useShellStore.setState({
      ...READY,
      inputText: "Fix the build",
      inputCaret: 13,
      focusRequest: 2,
    });
  });

  afterEach(() => withdraw());

  it("puts the words in the field that had focus as the press began, and leaves the main message alone", async () => {
    state().startRecording();
    await settle();
    // Focus moving on mid-recording leaves the words where the press began.
    vi.stubGlobal("document", { activeElement: null });
    state().acceptRecording(true);
    transcribed.resolve("ship it once checks pass");
    await settle();

    expect(insert).toHaveBeenCalledWith("ship it once checks pass");
    expect(state()).toMatchObject({
      transcribing: false,
      inputText: "Fix the build",
      focusRequest: 2,
    });
  });

  it("hands the words to the main message when the field leaves before they come back", async () => {
    state().startRecording();
    await settle();
    state().acceptRecording(true);
    const field = state().voiceField;
    if (field) state().dropVoiceField(field);
    transcribed.resolve("and the docs");
    await settle();

    expect(insert).not.toHaveBeenCalled();
    expect(state()).toMatchObject({
      voiceField: null,
      inputText: "Fix the build and the docs ",
      focusRequest: 3,
    });
  });
});
