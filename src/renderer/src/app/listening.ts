import type { ShellState } from "./store";

/**
 * Whether the first mate listens: a call is on, hold-to-talk is recording,
 * or the main message has a draft. The character and the tap command's
 * refusal both read it here.
 */
export const firstmateListens = (
  s: Pick<ShellState, "recording" | "inputText">,
  onCall: boolean,
): boolean => onCall || s.recording || s.inputText.length > 0;
