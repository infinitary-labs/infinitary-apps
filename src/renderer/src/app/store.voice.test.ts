import * as m from "@shared/i18n/messages.generated";
import { RecognizerError } from "@shared/voiceRecognizer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offerDictationField } from "../voice/dictationFields";
import { type Listening, voiceController } from "../voice/voiceController";
import { TRANSCRIBE_FAILED } from "./composer";
import { useShellStore } from "./store";
import { resetShell, settle } from "./storeTestKit";
import { holdsUnsentWords } from "./unsentWords";
import { VOICE_MODEL_DOWNLOAD_FAILED } from "./voice";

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
  const status = vi.fn(async () => ({ modelReady: false }));

  beforeEach(() => {
    ensureModel = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finishDownload = { resolve, reject };
        }),
    );
    vi.stubGlobal("window", { infinitary: { voice: { ensureModel, status } } });
    useShellStore.setState({ ...READY, voiceModelReady: false });
  });

  it("asks before the first download, and a hold while it downloads keeps showing its progress", () => {
    state().startRecording();
    expect(state()).toMatchObject({
      recording: false,
      voiceNotice: { kind: "consent", asks: "dictation" },
    });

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

  // docs/architecture.md section 8: "Dictation is ready once Whisper is there."
  it("lets the person dictate when only the live model's part of the download failed", async () => {
    state().startVoiceDownload();
    status.mockResolvedValueOnce({ modelReady: true });
    finishDownload.reject(new Error("Could not download encoder.int8.onnx (HTTP 404)."));
    await settle();
    expect(state()).toMatchObject({ voiceModelReady: true, voiceNotice: { kind: "error" } });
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
  let listening: Listening;
  /** Every word of the released recording is in, or its last piece has none. */
  let transcribed: { resolve: () => void; reject: (error: Error) => void };
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    send = vi.fn(async () => ({ ok: true as const }));
    vi.stubGlobal("window", {
      infinitary: {
        voice: { micAccess: async () => ({ access: "granted" }) },
        conversation: { send },
      },
    });
    vi.spyOn(voiceController, "start").mockImplementation(async (opened) => {
      listening = opened;
    });
    finish = vi.spyOn(voiceController, "finish").mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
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

  /** The recording's words come in, and they are all of them. */
  const say = (words: string) => {
    listening.onWords(0, words);
    transcribed.resolve();
  };

  it("puts a released recording's words at the caret and gives the box focus", async () => {
    useShellStore.setState({ inputText: "Fix the  please", inputCaret: 8, focusRequest: 4 });
    await record();

    state().acceptRecording(true);
    expect(finish).toHaveBeenCalledWith(true);
    expect(state()).toMatchObject({ recording: false, transcribing: true });
    say("reply row");
    await settle();

    expect(state()).toMatchObject({
      transcribing: false,
      inputText: "Fix the reply row please",
      inputCaret: 17,
      focusCaret: { request: state().focusRequest, at: 17 },
      focusYields: null,
    });
    expect(state().focusRequest).toBeGreaterThan(4);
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
    say("fix the reply row");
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
    const first = { listening, transcribed };
    await record();

    first.listening.onWords(0, "old words");
    first.transcribed.resolve();
    await settle();

    expect(state()).toMatchObject({ recording: true, inputText: "" });
  });

  // INF-3307's audit, row 11: abandoning a second recording while the first
  // transcribed left the box saying Transcribing, with nothing to clear it.
  it("stops saying Transcribing once a newer recording replaces one, even when that one is abandoned", async () => {
    await record();
    state().acceptRecording();
    const first = { listening, transcribed };
    await record();

    state().abandonRecording();
    first.listening.onWords(0, "old words");
    first.transcribed.resolve();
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
    say("the failing check");
    await settle();

    expect(send).toHaveBeenCalledWith("Look at the failing check");
    expect(state()).toMatchObject({ transcribing: false, inputText: "" });
  });

  // #2389: the message shows a recording's words before the last of them are
  // in, so Return pressed right after the release must not leave without those.
  it("holds a send pressed right after the release until the last words are in", async () => {
    await record();
    listening.onHeard(0, "look at the");
    state().acceptRecording(true);
    state().submit();
    await settle();
    expect(send).not.toHaveBeenCalled();

    listening.onHeard(0, "look at the failing check");
    transcribed.resolve();
    await settle();
    expect(send).toHaveBeenCalledExactlyOnceWith("look at the failing check");
  });

  it("corrects words where they stand after the release, and leaves a sent message's box empty", async () => {
    await record();
    listening.onHeard(0, "fix the reply row");
    state().acceptRecording(true);
    transcribed.resolve();
    await settle();
    expect(state()).toMatchObject({ transcribing: false, inputText: "fix the reply row " });
    const first = listening;
    await record();
    listening.onHeard(0, "and the docs");
    first.onWords(0, "Fix the reply row.");
    expect(state().inputText).toBe("Fix the reply row. and the docs ");
    state().acceptRecording(true);
    transcribed.resolve();
    await settle();
    state().submit();
    await settle();
    expect(send).toHaveBeenCalledExactlyOnceWith("Fix the reply row. and the docs");
    listening.onWords(0, "And the docs.");
    // Whisper can hear words in a last piece the live model heard none in.
    listening.onWords(1, "Thank you.");
    expect(state().inputText).toBe("");
  });

  it("leaves the box empty after a send straight from the recording, whatever Whisper hears later", async () => {
    finish.mockReturnValue(Promise.resolve());
    await record();
    listening.onHeard(0, "fix the reply row");
    state().submit();
    await settle();
    expect(send).toHaveBeenCalledExactlyOnceWith("fix the reply row");
    listening.onWords(1, "right?");
    expect(state().inputText).toBe("");
  });

  // Someone who downloaded dictation before the live model has only Whisper on disk.
  it("offers the live model's download once, after a recording that had to do without it, and again if it fails", async () => {
    const dictate = async () => {
      state().dismissVoiceNotice();
      await record();
      listening.onNoLiveModel();
      expect(state().voiceNotice).toBeNull();
      state().acceptRecording(true);
      say("fix the reply row");
      await settle();
    };
    await dictate();
    expect(state().voiceNotice).toEqual({ kind: "consent", asks: "live-words" });
    await dictate();
    expect(state().voiceNotice).toBeNull();

    // Its line says to try again, so the way to do that comes back.
    Object.assign(window.infinitary.voice, {
      ensureModel: () => Promise.reject(new Error("offline")),
      status: async () => ({ modelReady: true }),
    });
    state().startVoiceDownload();
    await settle();
    await dictate();
    expect(state().voiceNotice).toEqual({ kind: "consent", asks: "live-words" });
  });

  it("keeps the live model's download on show while the person dictates on", async () => {
    const downloading = { kind: "download", fraction: 0.4 } as const;
    useShellStore.setState({ voiceNotice: downloading });
    await record();
    expect(state().voiceNotice).toEqual(downloading);
    state().acceptRecording(true);
    say("fix the reply row");
    await settle();
    expect(state().voiceNotice).toEqual(downloading);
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

  // The maintainers' review of #3759: the last piece coming back let a message go without an
  // earlier one's words, which docs/composer.md says are never left out of a send.
  it("sends nothing when an earlier piece failed, though the last one came back", async () => {
    await record();
    listening.onWords(0, "Look at the check");
    state().submit();
    listening.onPieceFailed(new Error("whisper failed"));
    state().dismissVoiceNotice();
    listening.onWords(2, "on main.");
    transcribed.resolve();
    await settle();

    expect(send).not.toHaveBeenCalled();
    expect(state()).toMatchObject({
      transcribing: false,
      inputText: "Look at the check on main. ",
      voiceNotice: { kind: "error", message: TRANSCRIBE_FAILED },
    });

    // The person has read the line, so their next send takes the draft as it stands.
    state().submit();
    await settle();
    expect(send).toHaveBeenCalledExactlyOnceWith("Look at the check on main.");
  });

  // The maintainers' review of #3759: the newer recording used to cancel the send silently.
  it.each(["runs on", "is abandoned"])(
    "still sends a waiting message once, with all its words, when a newer recording %s",
    async (end) => {
      await record();
      state().submit();
      const first = { listening, transcribed };
      await record();
      if (end === "is abandoned") state().abandonRecording();
      expect(holdsUnsentWords(state())).toBe(true);

      first.listening.onWords(0, "Look at the check.");
      first.transcribed.resolve();
      await settle();

      expect(send).toHaveBeenCalledExactlyOnceWith("Look at the check.");
      expect(state()).toMatchObject({ inputText: "", recording: end === "runs on" });
      if (end === "is abandoned") return;
      state().acceptRecording();
      say("Then the docs.");
      await settle();
      expect(state().inputText).toBe("Then the docs. ");
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("shows a newer recording's words only once a waiting send has left the box", async () => {
    let fileReady = () => {};
    await record();
    const sent = state().afterWords(
      null,
      () =>
        new Promise<void>((resolve) => {
          fileReady = resolve;
        }),
    );
    say("Look at the check.");
    await record();
    listening.onWords(0, "Then the docs.");
    expect(state()).toMatchObject({ inputText: "Look at the check. ", voiceWordsIn: false });

    useShellStore.setState({ inputText: "", inputCaret: 0 });
    fileReady();
    await sent;
    expect(state()).toMatchObject({ inputText: "Then the docs. ", voiceWordsIn: true });
  });

  // The review of the same change: a newer recording's words that came back first went out
  // inside the message still waiting for its own.
  describe("whose newer recording is transcribed first", () => {
    let first: { listening: Listening; transcribed: typeof transcribed };
    beforeEach(async () => {
      await record();
      state().submit();
      first = { listening, transcribed };
      await record();
      listening.onWords(0, "Then the docs.");
      expect(state()).toMatchObject({ inputText: "", voiceWordsIn: false });
    });
    const firstWordsComeIn = async () => {
      first.listening.onWords(0, "Look at the check.");
      first.transcribed.resolve();
      await settle();
    };

    it("sends each message with its own words, in the order they were said", async () => {
      state().submit();
      transcribed.resolve();
      await settle();
      expect(send).not.toHaveBeenCalled();

      await firstWordsComeIn();
      expect(send.mock.calls).toEqual([["Look at the check."], ["Then the docs."]]);
      expect(state()).toMatchObject({ inputText: "", transcribing: false });
    });

    it("never shows them after Esc", async () => {
      state().abandonRecording();
      await firstWordsComeIn();
      expect(send).toHaveBeenCalledExactlyOnceWith("Look at the check.");
      expect(state().inputText).toBe("");
    });

    it("lets a recording begun after dictation was turned off and on show its words", async () => {
      state().applyDictation({ enabled: false, key: "AltRight" });
      state().applyDictation({ enabled: true, key: "AltRight" });
      await record();
      listening.onWords(0, "Start over.");
      expect(state().inputText).toBe("Start over. ");
    });
  });
});

// INF-5369's approved plan, piece 2: the dictation key writes into whichever
// field has focus, and the main message when none does (docs/composer.md,
// "Where the words go"). A card's reply stands for every such field here.
describe("a recording into the field that has focus", () => {
  let listening: Listening;
  let transcribed: { resolve: () => void };
  const element = { tagName: "TEXTAREA" };
  const reply = { text: "", focused: 0 };
  let withdraw: () => void;

  beforeEach(() => {
    vi.stubGlobal("window", {
      infinitary: { voice: { micAccess: async () => ({ access: "granted" }) } },
    });
    vi.stubGlobal("document", { activeElement: element });
    vi.spyOn(voiceController, "start").mockImplementation(async (opened) => {
      listening = opened;
    });
    vi.spyOn(voiceController, "finish").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          transcribed = { resolve };
        }),
    );
    Object.assign(reply, { text: "", focused: 0 });
    withdraw = offerDictationField({
      element: () => element as unknown as HTMLElement,
      read: () => ({ text: reply.text, caret: reply.text.length }),
      write: (text) => {
        reply.text = text;
      },
      focus: () => {
        reply.focused++;
      },
    });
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
    listening.onHeard(0, "ship it once");
    expect(reply).toEqual({ text: "ship it once ", focused: 0 });
    state().acceptRecording(true);
    listening.onHeard(0, "ship it once checks pass");
    transcribed.resolve();
    await settle();

    // Only the last word brings the focus back.
    expect(reply).toEqual({ text: "ship it once checks pass ", focused: 1 });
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
    listening.onWords(0, "and the docs");
    transcribed.resolve();
    await settle();

    expect(reply.text).toBe("");
    expect(state()).toMatchObject({
      voiceField: null,
      inputText: "Fix the build and the docs ",
      focusYields: null,
    });
    expect(state().focusRequest).toBeGreaterThan(2);
  });

  // The same review: a note goes out as its card's reply, which a newer recording may write into.
  it("sends a waiting note without ending a newer recording into its card's reply", async () => {
    const send = vi.fn(async (cardId: string, _reply: unknown) => ({ cardId, messages: [] }));
    vi.stubGlobal("window", {
      infinitary: {
        voice: { micAccess: async () => ({ access: "granted" }) },
        cards: { reply: send },
      },
    });
    state().startRecording();
    await settle();
    const first = listening;
    void state().afterWords(state().voiceField, () => {
      state().setReplyDraft("ask", `Note: ${reply.text}`);
      return state().sendReply("ask");
    });
    const noted = transcribed;
    withdraw();
    withdraw = offerDictationField({
      draft: "ask",
      element: () => element as unknown as HTMLElement,
      read: () => ({ text: state().replyDrafts.ask ?? "", caret: null }),
      write: (text) => state().setReplyDraft("ask", text),
      focus: () => {},
    });
    state().startRecording();
    await settle();
    first.onWords(0, "wider margins");
    noted.resolve();
    await settle();

    expect(send.mock.calls.map(([, text]) => text)).toEqual(["Note: wider margins"]);
    expect(state().recording).toBe(true);
  });

  describe("a card's reply sent while its last words are still coming", () => {
    const send = vi.fn(async (cardId: string, _reply: unknown) => ({ cardId, messages: [] }));
    let fail: (error: Error) => void;

    beforeEach(async () => {
      send.mockClear();
      vi.stubGlobal("window", {
        infinitary: {
          voice: { micAccess: async () => ({ access: "granted" }) },
          cards: { reply: send },
        },
      });
      vi.spyOn(voiceController, "finish").mockImplementation(
        () =>
          new Promise<void>((resolve, reject) => {
            transcribed = { resolve };
            fail = reject;
          }),
      );
      withdraw();
      withdraw = offerDictationField({
        draft: "ask",
        element: () => element as unknown as HTMLElement,
        read: () => ({ text: state().replyDrafts.ask ?? "", caret: null }),
        write: (text) => state().setReplyDraft("ask", text),
        focus: () => {},
      });
      state().startRecording();
      await settle();
      listening.onWords(0, "Ship it");
      state().acceptRecording(true);
      void state().sendReply("ask");
      await settle();
    });

    // #2389's review: the person sends and moves on to the next card before the last words are in.
    it("takes them along even when the field has left the page", async () => {
      const field = state().voiceField;
      if (field) state().dropVoiceField(field);
      listening.onWords(1, "once checks pass.");
      transcribed.resolve();
      await settle();

      expect(send.mock.calls.map(([, text]) => text)).toEqual(["Ship it once checks pass."]);
      expect(state()).toMatchObject({ transcribing: false, inputText: "Fix the build" });
    });

    // The maintainers' review of #3759: a newer recording used to cancel the send silently.
    it.each([
      { name: "the same field", leaves: false },
      { name: "the main message, the field gone", leaves: true },
    ])(
      "goes out once with all its words after a newer recording into $name",
      async ({ leaves }) => {
        const first = { listening, transcribed };
        const field = state().voiceField;
        if (field && leaves) {
          state().dropVoiceField(field);
          vi.stubGlobal("document", { activeElement: null });
        }
        state().startRecording();
        await settle();
        first.listening.onWords(1, "once checks pass.");
        first.transcribed.resolve();
        await settle();
        expect(send.mock.calls.map(([, text]) => text)).toEqual(["Ship it once checks pass."]);

        expect(state().recording).toBe(true);
        listening.onWords(0, "Then the docs.");
        expect(state()).toMatchObject(
          leaves
            ? { inputText: "Fix the build Then the docs. ", replyDrafts: {} }
            : { inputText: "Fix the build", replyDrafts: { ask: "Then the docs. " } },
        );
      },
    );

    it("lets a newer recording's words into the main message meanwhile", async () => {
      const first = { listening, transcribed };
      vi.stubGlobal("document", { activeElement: null });
      state().startRecording();
      await settle();
      listening.onWords(0, "Then the docs.");
      expect(state()).toMatchObject({
        inputText: "Fix the build Then the docs. ",
        replyDrafts: { ask: "Ship it " },
      });

      first.listening.onWords(1, "once checks pass.");
      first.transcribed.resolve();
      await settle();
      expect(send.mock.calls.map(([, text]) => text)).toEqual(["Ship it once checks pass."]);
    });

    it("leaves the reply empty after a send straight from the next recording", async () => {
      transcribed.resolve();
      await settle();
      vi.spyOn(voiceController, "finish").mockResolvedValue();
      state().startRecording();
      await settle();
      listening.onHeard(0, "and the docs");
      await state().sendReply("ask");
      listening.onWords(1, "right?");
      expect(state().replyDrafts.ask ?? "").toBe("");
    });

    it("sends nothing and keeps the draft when they cannot be transcribed", async () => {
      fail(new Error("whisper failed"));
      await settle();

      expect(send).not.toHaveBeenCalled();
      expect(state()).toMatchObject({
        transcribing: false,
        replyDrafts: { ask: "Ship it " },
        voiceNotice: { kind: "error", message: TRANSCRIBE_FAILED },
      });
    });
  });
});
