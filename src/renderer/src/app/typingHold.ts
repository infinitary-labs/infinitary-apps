import type { Card } from "@shared/cards";
import { TYPING_PAUSE_MS } from "@shared/typingPause";
import { isHeldEntry, stackEntry, stackOf, visibleCards } from "./stack";
import type { ShellState } from "./store";
import { typingTarget } from "./typingTarget";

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
  return typingTarget(active) ? active : null;
}

/**
 * Whether the person is typing in this window now (docs/typing-hold.md), so
 * a card that arrives waits off the stage until they stop: the window has
 * focus, a text field of this page holds the caret and words, and words went
 * into it within the pause.
 *
 * A card's own frame, and a panel's, is left out: the window cannot see
 * its keys or words. A card in front already keeps the stage while the
 * person types in it (`typingInShownCard`).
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

/**
 * The cards the typing hold keeps once the window draws `cards`: those it
 * held still open, and those arriving now that would take the stage while
 * the person types - new to this window, not held back already, and
 * arriving where no shown entry stays (an empty stage, or a push that takes
 * the shown card away), or declared to take the stage (docs/typing-hold.md).
 * The window gets changes grouped (`cardBroadcast.ts`), so one push can take
 * the shown card away and bring a new one, which the stack would show in its
 * place: whether the shown entry stays is read from the stack as `cards`
 * leave it. A declared card arriving while the person types in the shown
 * card is not held: it waits as new, one page away, as `reconcileStack`
 * keeps it. `pressed` are cards the person's own press brings, which it
 * never holds: one brought back from aside, and one a refused or lost press
 * returns with its reason. `hold` is the window's hold before these cards,
 * and `typing` whether the person types in the window now (`typingInWindow`)
 * and in the shown card's own field (`typingInShownCard`).
 */
export function typingHeldAfter(
  s: Pick<
    ShellState,
    "cards" | "cardIndex" | "heldBackCardIds" | "records" | "cardsSeeded" | "typingHeldCardIds"
  >,
  cards: Card[],
  hold: (card: Card) => boolean,
  pressed: ReadonlySet<string>,
  typing: { inWindow: boolean; inShownCard: boolean },
): string[] {
  const present = new Set(cards.map((card) => card.id));
  const kept = s.typingHeldCardIds.filter((id) => present.has(id) && !pressed.has(id));
  const arriving =
    s.cardsSeeded && typing.inWindow ? arrivals(s, cards, hold, pressed, typing.inShownCard) : [];
  if (arriving.length === 0 && kept.length === s.typingHeldCardIds.length)
    return s.typingHeldCardIds;
  return [...kept, ...arriving];
}

function arrivals(
  s: Pick<ShellState, "cards" | "cardIndex" | "heldBackCardIds" | "records">,
  cards: Card[],
  hold: (card: Card) => boolean,
  pressed: ReadonlySet<string>,
  inShownCard: boolean,
): string[] {
  const onStack = new Set(stackOf(s).map((entry) => entry.id));
  const arriving = visibleCards(cards);
  const shown = stackEntry(s);
  const shownStays =
    shown !== undefined &&
    (isHeldEntry(shown) || arriving.some((card) => card.id === shown.id && !hold(card)));
  return arriving
    .filter(
      (card) =>
        !pressed.has(card.id) &&
        !onStack.has(card.id) &&
        !s.heldBackCardIds.includes(card.id) &&
        !hold(card) &&
        (!shownStays || (card.holdsPlace === true && !inShownCard)),
    )
    .map((card) => card.id);
}
