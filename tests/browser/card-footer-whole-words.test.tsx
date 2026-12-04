import { DEFAULT_SAVED_KEYMAP } from "@shared/keymap";
import { PLATFORM_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { InstalledKeymap } from "../../src/main/keyboard";
import { CARD_DRAG_MIN } from "../../src/renderer/src/cards/cardGeometry";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, SHOWN_ENTRY, showCard, stageAtRest } from "./stack";
import { APP_WINDOW, openWindow } from "./window";

/**
 * A decision's footer buttons keep every word of their labels whole (the
 * captain's report: on Windows a three-button decision drew its middle
 * button as "Leave waitin" over "g"). Windows draws Ctrl+1 to Ctrl+3 in the
 * buttons, wider than a Mac's ⌘ keys, so three choices beside Chat do not
 * fit a regular card at their whole width; at the narrowest card they do
 * not fit even one word per line. A label may wrap between its words, and
 * every button and its words stay inside the card. When the choices take a
 * second row, the default keeps another choice beside it (design skill
 * ResponseCard footer rule), unless no choice fits beside it with whole
 * words: then the default takes a row of its own rather than split a word.
 * A label whose one word is wider than the row breaks that word inside its
 * button rather than leave the card.
 */

/** A test's name as a card names it: one word, with no place to break, wider than the narrowest card's row. */
const TEST_NAME = "test_card_footer_keeps_whole_words_on_the_narrowest_windows_card";

/**
 * The reported card; a plan decision whose own declining choice makes three;
 * one whose default's long word leaves no room for all three on one row; one
 * whose default names a test; and one whose last two choices each name a
 * check, too long to sit side by side on the narrowest card.
 */
const CARDS = [
  {
    id: "footer-words-sign-in",
    title: "Sign in to the forum",
    body: "<p>The forum asks for a sign-in first.</p>",
    actions: [
      { id: "open", label: "Open browser and sign in", default: true },
      { id: "later", label: "Remind me tomorrow", declines: true },
      { id: "leave", label: "Leave waiting" },
    ],
  },
  {
    id: "footer-words-plan",
    title: "Approve the footer plan",
    body: "<p>The plan changes how the card footer lays out its buttons.</p>",
    actions: [
      { id: "approve", label: "Approve and build", default: true },
      { id: "defer", label: "Save and defer" },
      { id: "abandon", label: "Abandon", declines: true },
    ],
  },
  {
    id: "footer-words-update",
    title: "The update did not finish",
    body: "<p>The download stopped halfway through the update.</p>",
    actions: [
      { id: "open", label: "Open troubleshooting", default: true },
      { id: "later", label: "Try again later" },
      { id: "skip", label: "Skip it", declines: true },
    ],
  },
  {
    id: "footer-words-test",
    title: "One test failed twice",
    body: "<p>The same test failed on both runs of the check.</p>",
    actions: [
      { id: "rerun", label: `Rerun ${TEST_NAME}`, default: true },
      { id: "keep", label: "Keep it as it is" },
      { id: "drop", label: "Drop it", declines: true },
    ],
  },
  {
    id: "footer-words-installer",
    title: "The installer check failed",
    body: "<p>The installer's signing check failed on the last build.</p>",
    actions: [
      { id: "rerun", label: "Rerun installer_signing_check", default: true },
      { id: "log", label: "Open the log" },
      { id: "skip", label: "Skip installer_signing_check", declines: true },
    ],
  },
];

/** Where a card's default sits on a row without another choice; every other card keeps company. */
const ALONE: Record<string, { usual: boolean; narrowest: boolean }> = {
  "footer-words-test": { usual: true, narrowest: true },
  "footer-words-installer": { usual: false, narrowest: true },
};

/** The shown card's footer choices, each with the text node of its label's own words. */
function labels(): { button: HTMLButtonElement; text: Text }[] {
  const buttons = document.querySelectorAll<HTMLButtonElement>(
    `${SHOWN_ENTRY} [data-card-actions] button[data-card-choice]`,
  );
  return [...buttons].map((button) => {
    // The label's own words: the drawn key and the hidden pending words are not the label.
    const label = [...button.querySelectorAll<HTMLElement>("span")].find(
      (span) =>
        span.childNodes.length === 1 &&
        span.firstChild?.nodeType === Node.TEXT_NODE &&
        !span.closest("[data-button-key]") &&
        getComputedStyle(span).visibility !== "hidden" &&
        span.textContent?.trim(),
    );
    const text = label?.firstChild as Text | undefined;
    if (!text) throw new Error(`The footer button ${button.textContent} drew no label`);
    return { button, text };
  });
}

/**
 * Each word of the shown card's footer choices that is drawn across two
 * lines, with its button's label. The test name is wider than the row, so it
 * must break; spilled() holds its pieces to its button instead.
 */
function splitWords(): string[] {
  return labels().flatMap(({ text }) =>
    [...(text.textContent ?? "").matchAll(/\S+/g)].flatMap((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      const lines = new Set(
        [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)),
      );
      return lines.size > 1 && word[0] !== TEST_NAME ? [`${word[0]} in ${text.textContent}`] : [];
    }),
  );
}

/** Each footer label with a drawn piece of its text outside its own button's box. */
function spilled(): string[] {
  return labels().flatMap(({ button, text }) => {
    const box = button.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(text);
    const out = [...range.getClientRects()].some(
      (piece) =>
        piece.width > 0 &&
        (piece.left < box.left - 0.5 ||
          piece.right > box.right + 0.5 ||
          piece.top < box.top - 0.5 ||
          piece.bottom > box.bottom + 0.5),
    );
    return out ? [text.textContent ?? ""] : [];
  });
}

/** Each footer button drawn past the shown card's left or right edge. */
function pastTheCard(): string[] {
  const card = document.querySelector(SHOWN_ENTRY)?.getBoundingClientRect();
  if (!card) throw new Error("No card is shown");
  return [...document.querySelectorAll(`${SHOWN_ENTRY} [data-card-actions] button`)]
    .filter((button) => {
      const box = button.getBoundingClientRect();
      return box.left < card.left - 0.5 || box.right > card.right + 0.5;
    })
    .map((button) => button.textContent ?? "");
}

/** Whether the shown card's default shares its line with another of its choices. */
function defaultAlone(): boolean {
  const choices = [
    ...document.querySelectorAll(`${SHOWN_ENTRY} [data-card-actions] button[data-card-choice]`),
  ];
  const line = (button: Element) => Math.round(button.getBoundingClientRect().top);
  const recommended = choices.find((button) => button.hasAttribute("data-card-action-default"));
  if (!recommended) throw new Error("The shown card drew no default");
  return !choices.some((button) => button !== recommended && line(button) === line(recommended));
}

test("on Windows a three-choice decision keeps each footer word whole inside its button and its default beside a choice where one fits, at the usual card and the narrowest", async () => {
  const home = subscribed(await seededHome({ cards: CARDS }));
  // The keys main installs on Windows: Ctrl, not ⌘.
  const keymap = new InstalledKeymap(
    {
      keymap: () => ({ saved: DEFAULT_SAVED_KEYMAP, unreadable: false }),
      setKeymap: () => {},
      subscribe: () => () => {},
    },
    "ctrl",
  );
  home["inf:keyboard:keymap"] = () => keymap.current();
  home["inf:keyboard:panels"] = (panels) => keymap.setPanels(panels);
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "win32");
  await page.viewport(APP_WINDOW.width, APP_WINDOW.height);
  await openWindow(bridge);

  /** Shows `title`'s card at rest and returns what its footer breaks. */
  async function broken(title: string, at: string) {
    await showCard(title);
    await bodyDrawn(title);
    await document.fonts.ready;
    await stageAtRest();
    return {
      at: `${title} at the ${at} card`,
      split: splitWords(),
      spilled: spilled(),
      past: pastTheCard(),
      alone: defaultAlone(),
    };
  }

  for (const card of CARDS) {
    const alone = ALONE[card.id] ?? { usual: false, narrowest: false };
    const usual = await broken(card.title, "usual");
    const keys = document.querySelectorAll(
      `${SHOWN_ENTRY} [data-card-actions] [data-card-choice] [data-button-key]`,
    );
    expect([...keys].map((key) => key.textContent)).toEqual(["Ctrl+3", "Ctrl+2", "Ctrl+1"]);
    expect(usual).toEqual({ at: usual.at, split: [], spilled: [], past: [], alone: alone.usual });

    // A card keeps its own dragged width; the right edge's Home key takes it to the narrowest.
    const edge = document.querySelector<HTMLElement>('[data-card-layer] [data-card-edge="right"]');
    if (!edge) throw new Error("The shown card drew no right edge");
    edge.focus();
    await userEvent.keyboard("{Home}");
    const layer = document.querySelector("[data-card-layer]") as Element;
    await expect.poll(() => layer.getBoundingClientRect().width).toBeCloseTo(CARD_DRAG_MIN, 0);
    const narrowest = await broken(card.title, "narrowest");
    expect(narrowest).toEqual({
      at: narrowest.at,
      split: [],
      spilled: [],
      past: [],
      alone: alone.narrowest,
    });
  }
});
