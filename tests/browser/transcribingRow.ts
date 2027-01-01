import { useShellStore } from "../../src/renderer/src/app/store";

/**
 * The main message's transcribing row (design/voice/VoiceInput.tsx) as a
 * browser test reads it, with the store set as `transcribeRecording`
 * (src/renderer/src/app/composer.ts) sets it, since the page has no
 * microphone to record from.
 */

export function recordIntoMain(): void {
  useShellStore.setState({ recording: true, transcribing: false, voiceField: null });
}

export function stopRecording(): void {
  useShellStore.setState({ recording: false, transcribing: true, voiceField: null });
}

export function transcribingRow(): string | null {
  const words = document.querySelector(
    "[data-voice-input-shell] [data-voice-input-foot] [data-voice-input-transcribing]",
  );
  return words ? (words.textContent ?? "") : null;
}

export function shellHeight(): number {
  const shell = document.querySelector("[data-voice-input-shell]");
  if (!shell) throw new Error("The window drew no message box");
  return Math.round(shell.getBoundingClientRect().height);
}
