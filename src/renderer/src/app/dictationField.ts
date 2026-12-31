import type React from "react";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { revealCaretSoon } from "../design/core/composerCaret";
import { type DictationField, offerDictationField } from "../voice/dictationFields";
import { wordsComing } from "./composer";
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
 * A field that leaves the page while its words come in hands the rest to
 * the main message, unless a send already waits for them: a draft saved
 * under `draft` still takes them then.
 */
export function useDictationField(
  element: RefObject<HTMLTextAreaElement | null>,
  read: () => string,
  write: (text: string) => void,
  draft?: string,
): DictationFieldState {
  const latest = useRef({ read, write });
  latest.current = { read, write };
  const field = useMemo<DictationField>(
    () => ({
      draft,
      element: () => element.current,
      read: () => ({
        text: latest.current.read(),
        caret: element.current?.selectionStart ?? null,
      }),
      write: (text, caret) => {
        flushSync(() => latest.current.write(text));
        const own = element.current;
        own?.setSelectionRange(caret, caret);
        if (own) revealCaretSoon(own);
      },
      focus: () => element.current?.focus(),
    }),
    [element, draft],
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
  const transcribing = useShellStore((s) => wordsComing(s, field));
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
