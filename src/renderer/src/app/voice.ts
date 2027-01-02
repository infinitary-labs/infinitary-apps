import type { DictationSettings } from "@shared/dictation";
import * as m from "@shared/i18n/messages.generated";
import { MAIN_FILES_KEY, whenPrepared } from "../attachments/intake";
import { type DictationField, focusedDictationField } from "../voice/dictationFields";
import { type MicLine, readMicAccess, settledMicLine } from "../voice/micAccess";
import { RECORDING_LIMIT_SECONDS } from "../voice/recordingPieces";
import { voiceController } from "../voice/voiceController";
import { insertVoiceTranscript } from "../voice/voiceInput";
import { releaseWhisper } from "../voice/whisperClient";
import {
  mainInputHeld,
  recordingIntoMain,
  transcribeFailedWords,
  transcribingIntoMain,
} from "./composer";
import type { ShellGet, ShellSet, ShellState } from "./store";

/**
 * The voice notice when the voice model's download fails, worded as the
 * module loads (English, before any language is set) for a spec; the notice
 * itself is worded when it goes up.
 */
export const VOICE_MODEL_DOWNLOAD_FAILED = m.shellVoiceDownloadFailed();

/** Hold-to-talk: the saved dictation choice, the recording and its transcript (docs/composer.md, "Voice"). */
export type VoiceSlice = {
  recording: boolean;
  /** The saved choice; no capture or key interception until it is read. */
  dictation: DictationSettings | null;
  pickingDictationKey: boolean;
  voiceGeneration: number;
  /**
   * The field the latest press of the dictation key writes into and draws
   * its mark and voice lines at, or null for the main message: the one with
   * focus as the press began (`focusedDictationField`). A field that leaves
   * the page sets it back to null (`dropVoiceField`), so its words land in
   * the main message.
   */
  voiceField: DictationField | null;
  applyDictation: (setting: DictationSettings) => void;
  /** null until the WebGPU/mic capability check settles (D-10 gate). */
  voiceSupported: boolean | null;
  voiceModelReady: boolean | null;
  voiceNotice:
    | null
    | { kind: "consent" }
    | { kind: "download"; fraction: number }
    /** `ofMain`: it is about the main message's words, whatever field a newer recording writes into. */
    | { kind: "error"; message: string; ofMain?: boolean }
    | { kind: "mic"; line: MicLine }
    /** The recording guard ended a recording; its words still land. */
    | { kind: "limit"; minutes: number }
    /** A message waited for words that never came, so it stayed; it goes once the message does. */
    | { kind: "nothing-heard" };
  /** The newest recording's words are still coming back. */
  transcribing: boolean;
  /**
   * The recordings of the main message that a send waited for and whose words
   * are still coming back, each by its `voiceGeneration`: their words land
   * even once a newer recording starts, which drops any other's
   * (docs/composer.md, "Enter while the words come back").
   */
  wordsOwed: readonly number[];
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
  /** A send waits for the main message's words: a recording still open there ends, and its words are owed. */
  finishForSend: () => void;
  abandonRecording: () => void;
  /**
   * A field leaving the page: if the dictation key writes into it, its
   * recording, its words still coming back and its voice lines go to the
   * main message instead, so nothing said is lost.
   */
  dropVoiceField: (field: DictationField) => void;
};

/** The field a voice line draws under: a line about the main message's words never draws under another. */
export function voiceNoticeField(
  s: Pick<ShellState, "voiceNotice" | "voiceField">,
): DictationField | null {
  const notice = s.voiceNotice;
  const ofMain = notice?.kind === "nothing-heard" || (notice?.kind === "error" && notice.ofMain);
  return ofMain ? null : s.voiceField;
}

export function voiceSlice(set: ShellSet, get: ShellGet): VoiceSlice {
  // The recordings, by generation, that have put any words in: a long one's
  // earlier pieces land before its end, which can be silent.
  const heard = new Set<number>();
  // The newest recording, by generation, that the controller was asked to open.
  let opened = 0;
  /** Whether a recording's words still land: the newest's, and any a send waited for. */
  const wanted = (generation: number) => {
    const { dictation, voiceGeneration, wordsOwed } = get();
    return (
      dictation?.enabled === true &&
      (generation === voiceGeneration || wordsOwed.includes(generation))
    );
  };
  /** The field a recording writes into; an earlier one still wanted writes into the main message. */
  const fieldOf = (generation: number) =>
    generation === get().voiceGeneration ? get().voiceField : null;
  const land = (generation: number, text: string) => {
    heard.add(generation);
    insertWords(set, text, fieldOf(generation));
  };
  /** Says why words are missing. The main message never leaves by itself without words it lost. */
  const lost = (generation: number, error: unknown) => {
    const ofMain = fieldOf(generation) === null;
    set({
      voiceNotice: { kind: "error", message: transcribeFailedWords(error), ofMain },
      ...(ofMain ? { queuedSend: null } : {}),
    });
  };
  /** A recording's words are in, or will never be. */
  const settle = (generation: number) => {
    heard.delete(generation);
    set((s) => ({
      wordsOwed: s.wordsOwed.filter((owed) => owed !== generation),
      ...(generation === s.voiceGeneration ? { transcribing: false } : {}),
    }));
  };
  return {
    recording: false,
    dictation: null,
    pickingDictationKey: false,
    voiceGeneration: 0,
    voiceField: null,
    applyDictation: (dictation) => {
      if (!dictation.enabled) {
        voiceController.abandon();
        releaseWhisper();
        set((s) => ({
          voiceGeneration: s.voiceGeneration + 1,
          recording: false,
          transcribing: false,
          wordsOwed: [],
          queuedSend: null,
          voiceNotice: null,
          voiceLimitStop: false,
        }));
      }
      set({ dictation, pickingDictationKey: false });
    },
    voiceSupported: null,
    voiceModelReady: null,
    voiceNotice: null,
    transcribing: false,
    wordsOwed: [],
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
        .catch(() => {
          if (!get().dictation?.enabled) return;
          set({
            voiceNotice: { kind: "error", message: m.shellVoiceDownloadFailed() },
          });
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
          set({ voiceNotice: { kind: "consent" }, voiceField });
        }
        return;
      }
      set((s) => ({
        voiceField,
        // A newer recording replaces one still transcribing: its words are
        // dropped unless they are owed, and only this generation could have
        // cleared Transcribing.
        voiceGeneration: s.voiceGeneration + 1,
        recording: true,
        transcribing: false,
        // The words a send waited for still land; the message waits for Enter.
        queuedSend: null,
        voiceLimitStop: false,
        // A line about microphone access stays until a hold works.
        voiceNotice: s.voiceNotice?.kind === "mic" ? s.voiceNotice : null,
      }));
      const generation = get().voiceGeneration;
      const current = () => generation === get().voiceGeneration && get().dictation?.enabled;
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
        opened = generation;
        try {
          await voiceController.start({
            wanted: () => wanted(generation),
            onPiece: (text) => {
              if (wanted(generation)) land(generation, text);
            },
            onPieceFailed: (error) => {
              if (wanted(generation)) lost(generation, error);
            },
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
      if (!get().recording) return;
      const generation = get().voiceGeneration;
      set((s) => ({
        recording: false,
        transcribing: true,
        // The message box takes focus with the recording's end, not only with its
        // words, so an Enter pressed meanwhile never presses a card's button.
        ...(s.voiceField === null ? { focusRequest: s.focusRequest + 1 } : {}),
      }));
      void voiceController
        .finish(held)
        .then(async (text) => {
          if (!wanted(generation)) return;
          if (text) land(generation, text);
          // Another field's words are none of the waiting message's.
          if (!get().queuedSend || fieldOf(generation)) return;
          if (!heard.has(generation)) {
            set({ queuedSend: null, voiceNotice: { kind: "nothing-heard" } });
            return;
          }
          // A queued send still waits for every file to be ready.
          await whenPrepared(MAIN_FILES_KEY);
          if (!wanted(generation) || !get().queuedSend) return;
          settle(generation);
          // With another recording's words still to come, the last one in sends.
          if (!transcribingIntoMain(get())) get().submit();
        })
        .catch((error: unknown) => {
          if (wanted(generation)) lost(generation, error);
        })
        .finally(() => settle(generation));
    },
    finishForSend: () => {
      const { recording, transcribing, voiceField, voiceGeneration, wordsOwed } = get();
      // Any earlier recording this send waits for is owed already.
      const newestInMain = voiceField === null && (recording || transcribing);
      if (newestInMain && !wordsOwed.includes(voiceGeneration))
        set({ wordsOwed: [...wordsOwed, voiceGeneration] });
      if (recordingIntoMain(get())) get().acceptRecording();
    },
    abandonRecording: () => {
      if (!get().recording) return;
      // Before the microphone's answer the controller still holds the recording
      // before this one, whose words may be owed.
      if (opened === get().voiceGeneration) voiceController.abandon();
      set({ recording: false });
    },
    dropVoiceField: (field) => {
      if (get().voiceField !== field) return;
      // Its recording's words now go into the main message, and nobody pressed Enter for them there.
      set((s) => ({
        voiceField: null,
        queuedSend: s.recording || s.transcribing ? null : s.queuedSend,
      }));
    },
  };
}

/** Puts dictated words at the caret of `field`, or of the main message for null. */
function insertWords(set: ShellSet, text: string, field: DictationField | null): void {
  if (field) {
    field.insert(text);
    return;
  }
  set((s) => {
    const next = insertVoiceTranscript(s.inputText, s.inputCaret, text);
    const landed = { inputText: next.text, inputCaret: next.caret };
    // A newer recording's own field keeps the focus.
    if (s.voiceField) return landed;
    return {
      ...landed,
      focusRequest: s.focusRequest + 1,
      focusCaret: { request: s.focusRequest + 1, at: next.caret },
    };
  });
}
