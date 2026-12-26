import { TYPING_CONTROL_SELECTOR } from "@shared/keyboardOffer";
import { TYPING_PAUSE_MS } from "@shared/typingPause";

/**
 * How often a held card reads the field again, in milliseconds. A send or
 * an emptied field is cleared from code, which fires no input event, so the
 * hold reads the field while it holds a card rather than waiting for one.
 */
const RELEASE_CHECK_MS = 250;

let lastInput = Number.NEGATIVE_INFINITY;

function hasWords(field: HTMLElement): boolean {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
    return field.value !== "";
  return (field.textContent ?? "") !== "";
}

/**
 * Where focus rests, when it is a text field of this page. A list picker
 * counts as a typing control for keys but is no field: its pick fires an
 * input event with no words typed.
 */
function typingField(): HTMLElement | null {
  if (typeof document === "undefined" || !document.hasFocus()) return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active instanceof HTMLSelectElement) return null;
  return active.isContentEditable || active.matches(TYPING_CONTROL_SELECTOR) ? active : null;
}

/**
 * Whether the person is typing in this window now (docs/quiet-mode.md,
 * "While the person types"), so a card that arrives waits off the stage
 * until they stop: the window has focus, a text field of this page holds the
 * caret and words, and words went into it within the pause.
 *
 * A card's own frame is left out: the window cannot see its keys or words,
 * and a card in front already keeps the stage while the person types in it
 * (`typingInShownCard`).
 */
export function typingInWindow(now: number = Date.now()): boolean {
  const field = typingField();
  return field !== null && hasWords(field) && now - lastInput < TYPING_PAUSE_MS;
}

let hold: { held: () => boolean; release: () => void } | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

function check(): void {
  if (hold?.held() && typingInWindow()) return;
  clearInterval(timer);
  timer = undefined;
  if (hold?.held()) hold.release();
}

/**
 * Starts hearing the window's typing. `held` says whether a card waits for
 * typing to stop; `release` lets it come. Returns the stop.
 */
export function followTypingHold(held: () => boolean, release: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  hold = { held, release };
  const input = (event: Event) => {
    if (event.target instanceof HTMLElement && event.target === typingField())
      lastInput = Date.now();
  };
  document.addEventListener("input", input, true);
  return () => {
    document.removeEventListener("input", input, true);
    clearInterval(timer);
    timer = undefined;
    hold = null;
  };
}

/** A card was just held for typing: read the field until typing stops. */
export function watchTypingHold(): void {
  if (hold) timer ??= setInterval(check, RELEASE_CHECK_MS);
}
