import { TYPING_CONTROL_SELECTOR } from "@shared/keyboardOffer";
import { IN_BROWSER_ATTRIBUTE } from "@shared/platform";
import { giveBackFrom } from "./frameFocus";
import {
  admitFrame,
  admittedFrame,
  moveExplained,
  notePageAct,
  noteTaker,
  nothingAdmitted,
  pressesSaid,
  saysPresses,
  startAdmitting,
} from "./framePress";

/** A key this lately means the captain is typing: a script that takes focus now may have taken a word. */
const TYPING_MS = 2_000;

/**
 * Gives focus back when a frame's script takes it in a paired browser
 * (docs/browser-door.md, "Focus in a browser"). Focus in a frame stands when
 * the window moved it there, which the page hears as the frame element
 * taking focus, when a Tab moved it, or when the captain pressed in that
 * frame (./framePress.ts). A click and a script's `focus()` look the same to
 * the page, so it asks the frame which presses it began before it decides.
 *
 * A frame that took focus from the captain's typing may have read a key, so
 * nothing that frame asks for counts as his press until its next document.
 */
export function guardFrameEntry(): () => void {
  if (!document.documentElement.hasAttribute(IN_BROWSER_ATTRIBUTE)) return () => {};
  // What in the page holds focus, and what focus left in this same task: the page hears the
  // element lose focus just before it hears that the window did.
  let holder: HTMLElement | null = null;
  let left: HTMLElement | null = null;
  let takenFrom: HTMLElement | null = null;
  let typedAt = Number.NEGATIVE_INFINITY;
  let asked: HTMLIFrameElement | null = null;

  const focused = () => {
    const active = document.activeElement;
    return active instanceof HTMLIFrameElement && saysPresses(active) ? active : null;
  };
  const refuse = (frame: HTMLIFrameElement) => {
    const from = admittedFrame() ?? takenFrom;
    const typing =
      takenFrom?.matches(TYPING_CONTROL_SELECTOR) && performance.now() - typedAt < TYPING_MS;
    if (typing || from instanceof HTMLIFrameElement) noteTaker(frame);
    giveBackFrom(frame, from);
  };
  const decide = () => {
    const frame = focused();
    if (!frame || frame === admittedFrame()) return;
    if (moveExplained(frame)) {
      admitFrame(frame);
      return;
    }
    if (asked === frame) return;
    asked = frame;
    void pressesSaid(frame).then(() => {
      if (asked === frame) asked = null;
      const now = focused();
      if (now !== frame) decide();
      else if (frame !== admittedFrame()) {
        if (moveExplained(frame)) admitFrame(frame);
        else refuse(frame);
      }
    });
  };

  const focusin = ({ target }: FocusEvent) => {
    if (target instanceof HTMLIFrameElement) admitFrame(target);
    else if (target instanceof HTMLElement) holder = target;
  };
  const focusout = ({ target }: FocusEvent) => {
    if (target === admittedFrame()) nothingAdmitted();
    left = holder;
    holder = null;
    window.setTimeout(() => {
      left = null;
    }, 0);
  };
  const focus = () => {
    if (document.activeElement !== admittedFrame()) nothingAdmitted();
    notePageAct();
    takenFrom = null;
  };
  const blur = () => {
    takenFrom = left;
    decide();
  };
  const pointer = () => notePageAct();
  const key = (event: KeyboardEvent) => {
    const tab = event.key === "Tab";
    notePageAct(tab);
    if (!tab) typedAt = performance.now();
  };

  const stopAdmitting = startAdmitting(decide);
  document.addEventListener("focusin", focusin, true);
  document.addEventListener("focusout", focusout, true);
  window.addEventListener("focus", focus);
  window.addEventListener("blur", blur);
  window.addEventListener("pointerdown", pointer, true);
  window.addEventListener("keydown", key, true);
  // Focus that moves from one frame to another passes the page by, but each frame's bridge says it did.
  window.addEventListener("message", decide);
  return () => {
    stopAdmitting();
    document.removeEventListener("focusin", focusin, true);
    document.removeEventListener("focusout", focusout, true);
    window.removeEventListener("focus", focus);
    window.removeEventListener("blur", blur);
    window.removeEventListener("pointerdown", pointer, true);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("message", decide);
  };
}
