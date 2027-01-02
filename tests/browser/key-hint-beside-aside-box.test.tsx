import * as m from "@shared/i18n/messages.generated";
import { nextKeys } from "@shared/keyboard";
import { presetKeymap, resolveBindings } from "@shared/keymap";
import { TMUX_PREFIX } from "@shared/keyPresets";
import { DEFAULT_KEY_REMINDERS } from "@shared/keyReminders";
import type React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { KeyHintBox } from "../../src/renderer/src/app/KeyHintBox";
import { KeyReminder } from "../../src/renderer/src/app/KeyReminder";
import { NextKeysHint } from "../../src/renderer/src/app/NextKeysHint";
import { PROMPT_NARROWED, PROMPT_SHIFTED } from "../../src/renderer/src/app/promptFoot";
import { PROMPT_MIN_WIDTH } from "../../src/renderer/src/app/promptGeometry";
import { useShellStore } from "../../src/renderer/src/app/store";
import styles from "../../src/renderer/src/design/styles.css?inline";
import { fakeBridge } from "./bridge";

/**
 * docs/keyboard.md, "Where a hint stands": with under 64 px free below the
 * message box, a key hint stands above the box, centred on it. Beside a left
 * rail that scrolls (outside request #2822) the box can narrow to clear the
 * right rail's headers and stand aside of the card's column (docs/renderer.md,
 * "Expanded panels beside the input"). The hint centres on it there too, where
 * the window's middle and its words' width would put it over those headers, no
 * wider than it, its words wrapping inside it wherever they can break.
 */

/** The page a 1100 × 640 window leaves at 150% Size, in px. */
const PAGE = { width: 1100 / 1.5, height: 640 / 1.5 };
/** How far the box stood aside there, toward the left rail. */
const ASIDE_PX = -85.33;
/** The floor that window left under the box, which leaves the hint no room below it. */
const FLOOR_PX = 24;
const PROPERTIES = [
  "--prompt-floor",
  "--prompt-notices",
  "--prompt-height",
  PROMPT_SHIFTED,
  PROMPT_NARROWED,
];

const bridge = fakeBridge({ "inf:keyboard:reminders": DEFAULT_KEY_REMINDERS });
beforeAll(() => {
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
});

const drawn: { root: Root; nodes: HTMLElement[] }[] = [];
afterEach(() => {
  for (const { root, nodes } of drawn.splice(0)) {
    flushSync(() => root.unmount());
    for (const node of nodes) node.remove();
  }
  for (const name of PROPERTIES) document.documentElement.style.removeProperty(name);
  useShellStore.setState({ cardColumnShift: 0 });
});

/** The key reminder's words for the sound button, as it showed in that window. */
const REMINDER = `${m.commandAmbientToggle()} ${m.shellKeyReminderHint()}`;

/** Draws `hint` in that window's page, over a message box that stood aside and, with `narrowed`, narrowed. */
function draw(hint: React.ReactNode, cardShift: number, narrowed?: number): HTMLElement {
  const sheet = document.createElement("style");
  sheet.textContent = styles;
  // The box the hint reads its place from; the hint never measures it.
  const dock = document.createElement("div");
  dock.setAttribute("data-prompt-dock", "");
  const overlay = document.createElement("div");
  overlay.style.cssText = `position: absolute; left: 0; top: 0; width: ${PAGE.width}px; height: ${PAGE.height}px;`;
  document.head.append(sheet);
  document.body.append(dock, overlay);
  const root = document.documentElement.style;
  root.setProperty("--prompt-floor", `${FLOOR_PX}px`);
  root.setProperty("--prompt-notices", "0px");
  root.setProperty("--prompt-height", "48px");
  root.setProperty(PROMPT_SHIFTED, `${ASIDE_PX}px`);
  if (narrowed !== undefined) root.setProperty(PROMPT_NARROWED, `${narrowed}px`);
  useShellStore.setState({ view: "home", cardColumnShift: cardShift });
  const reactRoot = createRoot(overlay);
  flushSync(() => reactRoot.render(hint));
  drawn.push({ root: reactRoot, nodes: [sheet, dock, overlay] });
  return overlay;
}

async function drawHint(cardShift: number, narrowed?: number): Promise<HTMLElement> {
  const overlay = draw(<KeyHintBox>{REMINDER}</KeyHintBox>, cardShift, narrowed);
  return above(overlay, "[data-key-hint-place]");
}

/** The hint `selector` finds once it stands above the box. */
async function above(overlay: HTMLElement, selector: string): Promise<HTMLElement> {
  await expect.poll(() => overlay.querySelector(selector)).not.toBeNull();
  const hint = overlay.querySelector<HTMLElement>(selector);
  if (!hint) throw new Error(`${selector} is not drawn`);
  await expect.poll(() => hint.getAttribute("data-key-hint-place")).toBe("line");
  return hint;
}

const middle = (node: HTMLElement) => {
  const box = node.getBoundingClientRect();
  return (box.left + box.right) / 2;
};

/** Where the narrowed box's columns run in that page. */
const NARROWED_BOX = {
  left: PAGE.width / 2 + ASIDE_PX - PROMPT_MIN_WIDTH / 2,
  right: PAGE.width / 2 + ASIDE_PX + PROMPT_MIN_WIDTH / 2,
};

/** The columns the hint's words are painted in: the outermost of their lines. */
function wordsSpan(hint: HTMLElement): { left: number; right: number } {
  const range = document.createRange();
  const walker = document.createTreeWalker(hint, NodeFilter.SHOW_TEXT);
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    range.selectNodeContents(text);
    for (const line of range.getClientRects()) {
      left = Math.min(left, line.left);
      right = Math.max(right, line.right);
    }
  }
  return { left, right };
}

/** The hint and every word it paints lie inside the narrowed box's columns. */
function expectInsideNarrowedBox(hint: HTMLElement): void {
  const box = hint.getBoundingClientRect();
  const words = wordsSpan(hint);
  expect(box.left).toBeGreaterThanOrEqual(NARROWED_BOX.left - 0.5);
  expect(box.right).toBeLessThanOrEqual(NARROWED_BOX.right + 0.5);
  expect(words.left).toBeGreaterThanOrEqual(NARROWED_BOX.left - 0.5);
  expect(words.right).toBeLessThanOrEqual(NARROWED_BOX.right + 0.5);
}

test("a key hint above the message box centres on it where the box stands aside", async () => {
  const hint = await drawHint(0);
  expect(middle(hint)).toBeCloseTo(PAGE.width / 2 + ASIDE_PX, 0);
});

test("the hint adds the box's stand aside to the card's column", async () => {
  const hint = await drawHint(40);
  expect(middle(hint)).toBeCloseTo(PAGE.width / 2 + 40 + ASIDE_PX, 0);
});

test("over a narrowed box the hint is no wider than the box, so it ends where the box does", async () => {
  const hint = await drawHint(0, PROMPT_MIN_WIDTH);
  const box = hint.getBoundingClientRect();
  expect(box.width).toBeLessThanOrEqual(PROMPT_MIN_WIDTH);
  expect(box.right).toBeLessThanOrEqual(NARROWED_BOX.right + 0.5);
});

test("a click's key reminder for a long command wraps its words inside a narrowed box", async () => {
  // The card view switch's command, whose words are among the longest a click reminds of.
  const overlay = draw(
    <>
      <button type="button" data-key-command="cards.view">
        {m.commandCardsView()}
      </button>
      <KeyReminder />
    </>,
    0,
    PROMPT_MIN_WIDTH,
  );
  const control = overlay.querySelector("button");
  if (!control) throw new Error("The control is not drawn");
  await userEvent.click(control);
  const hint = await above(overlay, "[data-key-reminder]");
  expect(hint.textContent).toContain(m.commandCardsView());
  expect(hint.textContent).toContain(m.shellKeyReminderHint());
  expectInsideNarrowedBox(hint);
});

test("the next keys after tmux's prefix wrap their words inside a narrowed box", async () => {
  const bindings = resolveBindings(presetKeymap("tmux"));
  const prefix = { ...TMUX_PREFIX, code: "KeyB", meta: false, alt: false, shift: false };
  const next = nextKeys({ ...prefix, ctrl: true, composing: false, repeat: false }, {}, bindings);
  expect(next.length).toBeGreaterThan(1);
  const overlay = draw(<NextKeysHint />, 0, PROMPT_MIN_WIDTH);
  bridge.push("inf:keyboard:next", { next });
  const hint = await above(overlay, "[data-next-keys]");
  expectInsideNarrowedBox(hint);
});
