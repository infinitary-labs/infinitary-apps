import type { DictationSettings } from "@shared/dictation";
import * as m from "@shared/i18n/messages.generated";
import type { RecognizerPlace } from "@shared/voice";
import { DictatedDraft, type DraftTarget } from "../voice/dictatedDraft";
import { type DictationField, focusedDictationField } from "../voice/dictationFields";
import { type MicLine, readMicAccess, settledMicLine } from "../voice/micAccess";
import { RECORDING_LIMIT_SECONDS } from "../voice/recordingPieces";
import { voiceController } from "../voice/voiceController";
import { releaseWhisper } from "../voice/whisperClient";
import { type DictationPlace, goesTo, mainInputHeld, transcribeFailedWords } from "./composer";
import type { ShellGet, ShellSet, ShellState } from "./store";

/**
 * The voice notice when the voice model's download fails, worded as the
 * module loads (English, before any language is set) for a spec; the notice
 * itself is worded when it goes up.
 */
export const VOICE_MODEL_DOWNLOAD_FAILED = m.shellVoiceDownloadFailed();

/** One recording's words on their way into a draft. */
type Dictation = {
  /** Where they go: a field, or null for the main message. */
  field: DictationField | null;
  draft: DictatedDraft;
  /** Settles once the last of them are in, and never fails; null until the recording ends. */
  ended: Promise<void> | null;
  /** Why some of them are missing from the draft. */
  failure: unknown;
};

/** Hold-to-talk: the saved dictation choice, the recording and its transcript (docs/composer.md, "Voice"). */
export type VoiceSlice = {
  recording: boolean;
  /** Words of the latest recording are in its field, so its draft is there to be read. */
  voiceWordsIn: boolean;
  /** The saved choice; no capture or key interception until it is read. */
  dictation: DictationSettings | null;
  pickingDictationKey: boolean;
  /**
   * The field the latest press of the dictation key writes into and draws
   * its mark and voice lines at, or null for the main message: the one with
   * focus as the press began (`focusedDictationField`). A field that leaves
   * the page sets it back to null (`dropVoiceField`), so its words land in
   * the main message.
   */
  voiceField: DictationField | null;
  applyDictation: (setting: DictationSettings) => void;
  /** Where this computer transcribes; null until it says. */
  voicePlace: RecognizerPlace | null;
  /** null until the WebGPU/mic capability check settles (D-10 gate). */
  voiceSupported: boolean | null;
  voiceModelReady: boolean | null;
  voiceNotice:
    | null
    /** A download to agree to: the models dictation needs, or the one more that shows words live. */
    | { kind: "consent"; asks: "dictation" | "live-words" }
    | { kind: "download"; fraction: number }
    | { kind: "error"; message: string }
    | { kind: "mic"; line: MicLine }
    /** The recording guard ended a recording; its words still land. */
    | { kind: "limit"; minutes: number };
  /** The latest recording has ended, and its last words are still coming. */
  transcribing: boolean;
  /**
   * The recording each waiting send waits for, oldest first. A newer
   * recording and its end leave these alone: their words still come in.
   */
  voiceSends: readonly Dictation[];
  /**
   * The recording guard ended a tapped recording, so the next press of the
   * dictation key is the stop the person meant: it opens nothing. A press
   * held across the guard ends it by its own release (`followDictationKey`).
   */
  voiceLimitStop: boolean;
  /** The press the guard was waiting for came, or a recording opened. */
  endVoiceLimitStop: () => void;
  startVoiceDownload: () => void;
  dismissVoiceNotice: () => void;
  /**
   * Reads microphone access again while a line says it is off: access
   * turned on in System Settings takes the line down (docs/composer.md).
   */
  recheckMicAccess: () => void;
  startRecording: () => void;
  acceptRecording: (held?: boolean) => void;
  abandonRecording: () => void;
  /**
   * Runs a send from a draft with every word said into it: at once when none
   * are on their way there, and otherwise once the last are in, ending a
   * recording that still runs. A recording begun meanwhile neither stops the
   * send nor joins it: its words into the same draft wait until the send has
   * left. When any word could not be transcribed nothing is sent, and the
   * draft stays.
   */
  afterWords: (into: DictationPlace, send: () => unknown) => Promise<void>;
  /**
   * A field leaving the page: if the dictation key writes into it, its
   * recording, its words still to come and its voice lines go to the
   * main message instead, so nothing said is lost. Words a send waits for
   * still go into the field's saved draft.
   */
  dropVoiceField: (field: DictationField) => void;
};

export function voiceSlice(set: ShellSet, get: ShellGet): VoiceSlice {
  const main = mainDraft(set, get);
  /** The latest recording; null once dictation is turned off. */
  let latest: Dictation | null = null;
  /** A send that waited is running, so whatever it sends through has its words already. */
  let waited = false;
  const awaited = (said: Dictation) => get().voiceSends.includes(said);
  /** The recordings sends wait for, oldest first, each until its send has left the box. */
  let leaving: readonly Dictation[] = [];
  /** Words and ends of newer recordings into those boxes, in order. */
  let behind: ReadonlyArray<{ said: Dictation; run: () => void }> = [];
  /** Runs once every send of an earlier recording has left the box `said` writes into. */
  const inTurn = (said: Dictation, run: () => void) => {
    const own = leaving.indexOf(said);
    // An older recording writes only where its words already stand.
    if (own < 0 && said !== latest) return run();
    const earlier = own < 0 ? leaving : leaving.slice(0, own);
    if (earlier.some(({ field }) => sameBox(field, said.field)))
      behind = [...behind, { said, run }];
    else run();
  };
  const left = (said: Dictation) => {
    const at = leaving.indexOf(said);
    if (at >= 0) leaving = leaving.toSpliced(at, 1);
    const waiting = behind;
    behind = [];
    for (const { said, run } of waiting) inTurn(said, run);
  };
  const sayFailed = (error: unknown) =>
    set({ voiceNotice: { kind: "error", message: transcribeFailedWords(error) } });
  const failed = (said: Dictation, error: unknown) => {
    if (said !== latest && !awaited(said)) return;
    said.failure = error;
    sayFailed(error);
  };
  /** Ends a recording that still runs, and settles once its last words are in. */
  const lastWords = (said: Dictation, held = false): Promise<void> => {
    if (said.ended) return said.ended;
    set({ recording: false, transcribing: true });
    said.ended = voiceController
      .finish(held)
      .catch((error: unknown) => failed(said, error))
      .then(() => new Promise<void>((resolve) => inTurn(said, resolve)))
      .then(() => {
        said.draft.close();
        if (said !== latest) return;
        set({ transcribing: false });
        if (liveWords !== "missing" || get().voiceNotice) return;
        liveWords = "offered";
        set({ voiceNotice: { kind: "consent", asks: "live-words" } });
      });
    return said.ended;
  };
  /** The recording a send from a draft waits for: the latest one into it. */
  const waitsFor = (into: DictationPlace): Dictation | undefined => {
    const { recording, transcribing, voiceSends } = get();
    return latest && (recording || transcribing) && goesTo(latest.field, into)
      ? latest
      : voiceSends.findLast(({ field }) => goesTo(field, into));
  };
  // Dictation works without the live model, so its download is offered once a run, never insisted on.
  let liveWords: "unknown" | "missing" | "offered" = "unknown";
  return {
    recording: false,
    voiceWordsIn: false,
    dictation: null,
    pickingDictationKey: false,
    voiceField: null,
    applyDictation: (dictation) => {
      if (!dictation.enabled) {
        latest = null;
        leaving = [];
        set({
          recording: false,
          transcribing: false,
          voiceSends: [],
          voiceNotice: null,
          voiceLimitStop: false,
        });
        voiceController.abandon();
        releaseWhisper();
      }
      set({ dictation, pickingDictationKey: false });
    },
    voicePlace: null,
    voiceSupported: null,
    voiceModelReady: null,
    voiceNotice: null,
    transcribing: false,
    voiceSends: [],
    voiceLimitStop: false,
    endVoiceLimitStop: () => {
      if (get().voiceLimitStop) set({ voiceLimitStop: false });
    },
    startVoiceDownload: () => {
      if (!get().dictation?.enabled) return;
      set({ voiceNotice: { kind: "download", fraction: 0 } });
      void window.infinitary.voice
        .ensureModel()
        .then(() => {
          set({ voiceModelReady: true, voiceNotice: null });
        })
        .catch(async () => {
          if (get().dictation?.enabled)
            set({ voiceNotice: { kind: "error", message: m.shellVoiceDownloadFailed() } });
          // Whisper comes first and is all dictation needs, so the live model may be offered again.
          liveWords = "unknown";
          const status = await window.infinitary.voice.status().catch(() => null);
          if (status) set({ voiceModelReady: status.modelReady });
        });
    },
    dismissVoiceNotice: () => set({ voiceNotice: null }),
    recheckMicAccess: () => {
      const shown = get().voiceNotice;
      if (shown?.kind !== "mic" || shown.line === "asking") return;
      void readMicAccess().then((access) => {
        const now = get().voiceNotice;
        if (now?.kind !== "mic" || now.line === "asking") return;
        const line = settledMicLine(access);
        set({ voiceNotice: line ? { kind: "mic", line } : null });
      });
    },
    startRecording: () => {
      const { view, recording, voiceSupported, voiceModelReady } = get();
      if (
        !get().dictation?.enabled ||
        get().pickingDictationKey ||
        view !== "home" ||
        recording ||
        voiceSupported !== true
      )
        return;
      // A held input ignores hold-to-talk too (docs/first-launch.md).
      if (mainInputHeld(get())) return;
      // The words go where the person is typing, and its lines draw there.
      const voiceField = focusedDictationField();
      if (voiceModelReady !== true) {
        // First use: the model downloads once, with consent (section 8).
        if (get().voiceNotice?.kind !== "download") {
          set({ voiceNotice: { kind: "consent", asks: "dictation" }, voiceField });
        }
        return;
      }
      set((s) => ({
        voiceField,
        // A newer recording replaces one still transcribing: with none in yet, its words are
        // dropped unless a send waits for them, and only the latest clears Transcribing.
        recording: true,
        voiceWordsIn: false,
        transcribing: false,
        voiceLimitStop: false,
        // A line about microphone access stays until a hold works, and a download's until it is done.
        voiceNotice:
          s.voiceNotice?.kind === "mic" || s.voiceNotice?.kind === "download"
            ? s.voiceNotice
            : null,
      }));
      const draft = new DictatedDraft(voiceField ?? main);
      const said: Dictation = { field: voiceField, draft, ended: null, failure: null };
      latest = said;
      const current = () => said === latest;
      const show = (put: () => boolean) =>
        inTurn(said, () => {
          // An earlier recording's words go on where they stand; with none standing, the rest are dropped.
          if (!current() && !awaited(said)) draft.close();
          const voiceWordsIn = put();
          if (current() && voiceWordsIn !== get().voiceWordsIn) set({ voiceWordsIn });
        });
      const stopWith = (voiceNotice: ShellState["voiceNotice"]) =>
        set({ recording: false, voiceNotice });
      // macOS's answer, read without asking, says which line goes under the
      // input (docs/composer.md, "Voice"): none, macOS is asking, or why the
      // microphone stays shut.
      void readMicAccess().then(async (access) => {
        if (!current()) return;
        const refused = settledMicLine(access);
        if (refused) return stopWith({ kind: "mic", line: refused });
        // Stopped before the answer came: nothing opens.
        if (!get().recording) return;
        if (access === "not-determined") set({ voiceNotice: { kind: "mic", line: "asking" } });
        try {
          await voiceController.start({
            onHeard: (piece, words) => show(() => draft.hear(piece, words)),
            onWords: (piece, words) => show(() => draft.put(piece, words)),
            onNoLiveModel: () => {
              if (liveWords === "unknown") liveWords = "missing";
            },
            onPieceFailed: (error) => failed(said, error),
            awaited: () => awaited(said),
            // The guard finishes the capture like a release, and says so.
            onLimit: () => {
              if (!current() || !get().recording) return;
              set({
                voiceLimitStop: true,
                voiceNotice: { kind: "limit", minutes: RECORDING_LIMIT_SECONDS / 60 },
              });
              get().acceptRecording();
            },
          });
        } catch {
          const line = settledMicLine(await readMicAccess());
          if (!current()) return;
          if (line) return stopWith({ kind: "mic", line });
          if (get().recording) {
            return stopWith({
              kind: "error",
              message: m.shellVoiceMicUnavailable(),
            });
          }
        }
        // Answered, or a hold that works: every microphone line comes down.
        if (current() && get().voiceNotice?.kind === "mic") set({ voiceNotice: null });
      });
    },
    acceptRecording: (held = false) => {
      const said = latest;
      if (!get().recording || !said) return;
      void lastWords(said, held).then(() => {
        if (said === latest && get().voiceWordsIn) said.draft.focus();
      });
    },
    abandonRecording: () => {
      if (!get().recording) return;
      voiceController.abandon();
      set({ recording: false });
      behind = behind.filter(({ said }) => said !== latest);
      latest?.draft.takeBack();
    },
    afterWords: async (into, send) => {
      const said = waited ? undefined : waitsFor(into);
      if (!said) return void (await send());
      set((s) => ({ voiceSends: [...s.voiceSends, said] }));
      leaving = [...leaving, said];
      try {
        await lastWords(said);
        const { voiceSends } = get();
        // Turning dictation off drops the send with its words.
        if (!voiceSends.includes(said)) return;
        set({ voiceSends: voiceSends.toSpliced(voiceSends.indexOf(said), 1) });
        // Said again: the line from the piece itself may be closed by now.
        if (said.failure !== null) return sayFailed(said.failure);
        waited = true;
        let sent: unknown;
        try {
          sent = send();
        } finally {
          waited = false;
        }
        await sent;
      } finally {
        // Read again now that the send has emptied the box, so nothing is corrected in what it holds next.
        said.draft.close();
        left(said);
      }
    },
    dropVoiceField: (field) => {
      const { voiceField, voiceSends } = get();
      const saved = (said: Dictation) => field.draft !== undefined && awaited(said);
      for (const said of latest ? [latest, ...voiceSends] : voiceSends) {
        if (said.field !== field || saved(said)) continue;
        said.draft.move(field, main);
        said.field = null;
        set({ voiceSends: [...voiceSends] });
      }
      if (voiceField !== field) return;
      // Words that go into the saved draft are none the main message waits for.
      set({ voiceField: null, ...(latest && saved(latest) ? { transcribing: false } : {}) });
    },
  };
}

/** Two recordings write into one draft: the same field, or a field and a later one on its saved draft. */
function sameBox(one: DictationField | null, other: DictationField | null): boolean {
  return one === other || (one?.draft !== undefined && one.draft === other?.draft);
}

/** The main message as a draft for dictated words. */
function mainDraft(set: ShellSet, get: ShellGet): DraftTarget {
  const show = (inputText: string, caret: number, yields: boolean) =>
    set((s) => ({
      inputText,
      inputCaret: caret,
      focusRequest: s.focusRequest + 1,
      focusCaret: { request: s.focusRequest + 1, at: caret },
      focusYields: yields ? s.focusRequest + 1 : null,
    }));
  const read = () => ({ text: get().inputText, caret: get().inputCaret });
  return {
    read,
    write: (text, caret) => show(text, caret, true),
    focus: () => {
      const { text, caret } = read();
      show(text, caret ?? text.length, false);
    },
  };
}
