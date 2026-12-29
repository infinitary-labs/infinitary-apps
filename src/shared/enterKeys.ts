/**
 * What an Enter does in a message field: the composer's own table (design skill
 * `components/voice/VoiceInput.prompt.md`, "Keys"; `docs/composer.md`), which a card's reply field and the note box on
 * a shared card's page (`src/share-page/`, docs/card-links.md "Notes") both read, so the two answer Enter alike. Pure
 * and free of imports beyond types, so the page bundles it without the app's keyboard commands.
 */

import type { KeySystem } from "./platform";

/** What an Enter keydown does. `ignore` still swallows the key: no send, no line. */
export type EnterAction = "send" | "newline" | "ignore";

/** The key a person chose to send a message with (docs/composer.md, "Keys"). */
export const SEND_KEYS = ["enter", "ctrl-enter", "alt-enter"] as const;
export type SendKey = (typeof SEND_KEYS)[number];

/** A send key as Keyboard settings names it, in the words the keyboard writes. */
export function sendKeyName(send: SendKey, system: KeySystem = "mac"): string {
  // i18n-exempt: key names stay as the keyboard writes them (docs/i18n.md, "What stays English")
  if (send === "enter") return "Enter";
  // i18n-exempt: key names stay as the keyboard writes them
  if (send === "alt-enter") return system === "mac" ? "⌥Enter" : "Alt+Enter";
  // i18n-exempt: key names stay as the keyboard writes them
  return system === "mac" ? "⌘Enter" : "Ctrl+Enter";
}

/** A send key as a message field's hint and Chat draw it beside their words. */
export function sendKeyCap(send: SendKey, system: KeySystem = "mac"): string {
  if (send === "enter") return "⏎";
  if (system !== "mac") return sendKeyName(send, system);
  return send === "alt-enter" ? "⌥⏎" : "⌘⏎";
}

export type EnterKeys = {
  shift: boolean;
  alt: boolean;
  meta: boolean;
  ctrl: boolean;
  /** The Enter confirms an input-method candidate (`isComposing` or keyCode 229). */
  composing: boolean;
  /** The caret sits inside an open ``` code block (`isInsideOpenFence`). */
  inFence: boolean;
  recording: boolean;
  /** The platform repeats a held Enter. */
  repeat?: boolean;
  /** The chosen send key; Enter where none is named. */
  send?: SendKey;
};

/**
 * Cmd or Ctrl + Enter always sends, whatever key was chosen. With Enter as
 * the send key, Shift or Option adds a line, and so does Enter inside an open
 * code block. With Ctrl+Enter or Alt+Enter chosen, every other Enter adds a
 * line, and Alt+Enter without Shift sends where it is the chosen key, inside
 * a code block too. An input method's Enter and an Enter
 * while recording do nothing at all - in particular, never a line (the
 * Korean 2-Set trap, where a guard that only skips the send lets the
 * textarea insert one).
 *
 * A held Enter sends once: its repeats send nothing, so an Enter held on a
 * card's button that closes the card never sends the main message focus
 * goes back to (docs/keyboard.md, "Cards and frames"). A held Shift+Enter
 * still adds a line per repeat, as any held key types.
 *
 * Option cannot say which side is held on an Enter keydown, and need not:
 * the chosen dictation key starts a recording, and Enter while recording is
 * `ignore`, so an Option+Enter that gets here is either side when not recording, and a line is harmless in both.
 */
export function enterAction(keys: EnterKeys): EnterAction {
  if (keys.composing || keys.recording) return "ignore";
  const send = keys.repeat ? "ignore" : "send";
  if (keys.meta || keys.ctrl) return send;
  if (keys.send === "alt-enter") return keys.alt && !keys.shift ? send : "newline";
  if (keys.send === "ctrl-enter" || keys.shift || keys.alt) return "newline";
  if (keys.inFence) return "newline";
  return send;
}

const FENCE_LINE = /^[ \t]*```/;

/**
 * Whether the caret is inside an unclosed ``` block: an odd number of lines
 * before the caret open with a fence (indentation allowed). The caret's own
 * line counts up to the caret, so Enter right after an opening fence adds a
 * line and Enter right after the closing one sends. `~~~` and a ``` in the
 * middle of a line are not fences here.
 */
export function isInsideOpenFence(text: string, caret: number): boolean {
  let fences = 0;
  for (const line of text.slice(0, Math.max(0, caret)).split("\n")) {
    if (FENCE_LINE.test(line)) fences++;
  }
  return fences % 2 === 1;
}
