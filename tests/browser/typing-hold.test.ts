import { TYPING_PAUSE_MS } from "@shared/typingPause";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import {
  followTypingHold,
  typingInWindow,
  watchTypingHold,
} from "../../src/renderer/src/app/typingHold";

/**
 * Issue #1801: "while the person types anywhere in Infinitary, including the
 * main message box, no new card comes to the front until they send or stop
 * typing". What counts as typing, read from the page's own focus and the
 * browser's own key input: a focused text field of the page that holds
 * words and took them within the pause, in a window that has focus.
 */

let stop: () => void = () => {};
let focused = true;

beforeEach(() => {
  focused = true;
  // A headless page's own focus follows the test runner's window, so the
  // window's focus is the test's to say.
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => focused });
  document.body.innerHTML = `
    <textarea id="message" aria-label="Message the first mate"></textarea>
    <div id="reply" contenteditable="true" role="textbox" aria-label="Reply"></div>
    <select id="size" aria-label="Size"><option>Usual</option><option>Large</option></select>
    <button id="send" type="button">Send</button>`;
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hasFocus");
  document.body.innerHTML = "";
});

const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

test("counts typing only in a focused field of the page holding words, until the pause", async () => {
  stop = followTypingHold(
    () => false,
    () => {},
  );
  const message = field<HTMLTextAreaElement>("message");
  expect(typingInWindow()).toBe(false);

  await userEvent.type(message, "Remind the crew to check the mooring lines");
  expect(typingInWindow()).toBe(true);
  expect(typingInWindow(Date.now() + TYPING_PAUSE_MS)).toBe(false);

  focused = false;
  expect(typingInWindow()).toBe(false);
  focused = true;

  field<HTMLButtonElement>("send").focus();
  expect(typingInWindow()).toBe(false);

  message.focus();
  message.value = "";
  expect(typingInWindow()).toBe(false);

  await userEvent.type(field("reply"), "Yes, the north basin");
  expect(typingInWindow()).toBe(true);

  const size = field<HTMLSelectElement>("size");
  await userEvent.selectOptions(size, "Large");
  size.focus();
  expect(typingInWindow()).toBe(false);
});

test("lets a held card come when the field is emptied from code or typing pauses, and not before", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  let held = true;
  let released = 0;
  stop = followTypingHold(
    () => held,
    () => {
      held = false;
      released += 1;
    },
  );
  const message = field<HTMLTextAreaElement>("message");

  await userEvent.type(message, "Remind the crew");
  watchTypingHold();
  vi.advanceTimersByTime(TYPING_PAUSE_MS - 1_000);
  expect(released).toBe(0);
  // A send clears the box from code, with no input event.
  message.value = "";
  vi.advanceTimersByTime(250);
  expect(released).toBe(1);

  held = true;
  await userEvent.type(message, "Then the harbour master");
  watchTypingHold();
  vi.advanceTimersByTime(TYPING_PAUSE_MS - 250);
  expect(released).toBe(1);
  vi.advanceTimersByTime(500);
  expect(released).toBe(2);
});
