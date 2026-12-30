import type React from "react";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { revealCaretSoon } from "../design/core/composerCaret";
import { type DictationField, offerDictationField } from "../voice/dictationFields";
import { insertVoiceTranscript } from "../voice/voiceInput";
import { isDictationKey } from "./dictationKey";
import { useShellStore } from "./store";

/** A field the dictation key writes into, as it reads its own recording. */
export type DictationFieldState = {
  /** The field as the voice store holds it, for the voice lines drawn under it. */
  field: DictationField;
  recording: boolean;
  /** Recording with none of its words in yet: the draft stands back until there is something to read. */
  dimmed: boolean;
  transcribing: boolean;
  /**
   * The field's keydown, before its own keys: true when the key is not the
   * field's. Escape while this field records abandons the recording and
   * stops there, and the dictation key goes on to the window, where
   * `followDictationKey` hears it.
   */
  keyDown: (event: React.KeyboardEvent) => boolean;
};

/**
 * Offers a field to the dictation key while it is on the page (docs/
 * composer.md, "Voice"): with focus in it, a recording writes its words at
 * the field's caret through `write`, the field keeps the focus and the
 * caret goes after them. `read` is the field's draft as it stands then.
 * A field that leaves the page before its words come back hands them to
 * the main message.
 */
export function useDictationField(
  element: RefObject<HTMLTextAreaElement | null>,
  read: () => string,
  write: (text: string) => void,
): DictationFieldState {
  const latest = useRef({ read, write });
  latest.current = { read, write };
  const field = useMemo<DictationField>(
    () => ({
      element: () => element.current,
      insert: (words) => {
        const own = element.current;
        const before = { text: latest.current.read(), caret: own?.selectionStart ?? null };
        const next = insertVoiceTranscript(before.text, before.caret, words);
        const show = (text: string, caret: number) => {
          flushSync(() => latest.current.write(text));
          own?.setSelectionRange(caret, caret);
          if (own) revealCaretSoon(own);
        };
        show(next.text, next.caret);
        // Words land every few seconds while the person talks: only the last
        // ones bring back a focus they moved.
        if (!useShellStore.getState().recording) own?.focus();
        return () => {
          if (latest.current.read() !== next.text) return;
          show(before.text, before.caret ?? before.text.length);
        };
      },
    }),
    [element],
  );
  useEffect(() => {
    const withdraw = offerDictationField(field);
    return () => {
      withdraw();
      useShellStore.getState().dropVoiceField(field);
    };
  }, [field]);
  const recording = useShellStore((s) => s.recording && s.voiceField === field);
  const dimmed = useShellStore((s) => s.recording && s.voiceField === field && !s.voiceWordsIn);
  const transcribing = useShellStore((s) => s.transcribing && s.voiceField === field);
  return {
    field,
    recording,
    dimmed,
    transcribing,
    keyDown: (event) => {
      const s = useShellStore.getState();
      if (
        event.key === "Escape" &&
        s.recording &&
        s.voiceField === field &&
        !event.nativeEvent.isComposing
      ) {
        event.preventDefault();
        event.stopPropagation();
        s.abandonRecording();
        return true;
      }
      return isDictationKey(event);
    },
  };
}
