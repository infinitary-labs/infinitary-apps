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
 * every button and its words stay inside the card, clear of the key. When
 * the choices take a second row, the default keeps another choice beside it
 * (design skill ResponseCard footer rule): the one before it, or another
 * that fits. Only when no choice fits beside it with whole words does the
 * default take a row without one (the captain's choice of that fallback over
 * a split word). A label whose one word is wider than the row breaks that
 * word inside its button rather than leave the card. A focused choice keeps
 * its focus while the row reflows, each choice keeps its key wherever it is
 * drawn (the captain's choice: a resize never changes what a key presses),
 * and Tab follows the drawn rows.
 */

/** A test's name as a card names it: one word, with no place to break, wider than the narrowest card's row. */
const TEST_NAME = "test_card_footer_keeps_whole_words_on_the_narrowest_windows_card";

/**
 * The reported card; a plan decision whose own declining choice makes three;
 * one whose default's long word leaves no room for all three on one row; one
 * whose default names a test; one whose choice before the default names a
 * check too long to sit beside it on the narrowest card, while its first
 * choice fits there; and one where no choice fits beside the default there.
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
  {
    id: "footer-words-signing",
    title: "The signing check failed",
    body: "<p>The signing check failed on the last build.</p>",
    actions: [
      { id: "rerun", label: "Rerun installer_signing_check", default: true },
      { id: "log", label: "Open installer_signing_check_log" },
      { id: "skip", label: "Skip installer_signing_check", declines: true },
    ],
  },
];

/**
 * The choices on the default's row with Ctrl keys, at the usual card and the
 * narrowest, where the card tests which choice keeps it company; every other
 * card's default keeps one.
 */
const BESIDE: Record<string, { usual: string[]; narrowest: string[] }> = {
  "footer-words-test": { usual: [], narrowest: [] },
  "footer-words-installer": {
    usual: ["Skip installer_signing_check"],
    narrowest: ["Open the log"],
  },
  "footer-words-signing": { usual: ["Skip installer_signing_check"], narrowest: [] },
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

/** How many lines each word of the shown card's footer labels is drawn on, by word and label. */
function wordLines(): { word: string; label: string; lines: number }[] {
  return labels().flatMap(({ text }) =>
    [...(text.textContent ?? "").matchAll(/\S+/g)].map((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      const tops = new Set(
        [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)),
      );
      return { word: word[0], label: text.textContent ?? "", lines: tops.size };
    }),
  );
}

/** Each word drawn across two lines, but the test name, which is wider than the row. */
function splitWords(): string[] {
  return wordLines()
    .filter(({ word, lines }) => lines > 1 && word !== TEST_NAME)
    .map(({ word, label }) => `${word} in ${label}`);
}

/** Whether the test name is drawn whole in its label and broken over more than one line. */
function testNameBroken(): boolean {
  const name = wordLines().find(({ word }) => word === TEST_NAME);
  return name !== undefined && name.lines > 1;
}

/** Each footer choice's label with the key drawn in its button. */
function keysDrawn(): Record<string, string> {
  return Object.fromEntries(
    labels().map(({ button, text }) => [
      text.textContent ?? "",
      button.querySelector("[data-button-key]")?.textContent ?? "",
    ]),
  );
}

/**
 * The keys a card's choices show: Ctrl+1 the default, then Ctrl+2 and Ctrl+3
 * from the right edge leftward as the card lists them (docs/keyboard.md),
 * which puts the last listed choice nearest the default.
 */
function keysListed(card: (typeof CARDS)[number]): Record<string, string> {
  const [first, middle, last] = card.actions;
  return {
    [first?.label ?? ""]: "Ctrl+1",
    [last?.label ?? ""]: "Ctrl+2",
    [middle?.label ?? ""]: "Ctrl+3",
  };
}

/**
 * Each footer label with a drawn piece of its text outside its own button's
 * box or over the button's key.
 */
function spilled(): string[] {
  const overlaps = (a: DOMRect, b: DOMRect) =>
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5;
  return labels().flatMap(({ button, text }) => {
    const box = button.getBoundingClientRect();
    const key = button.querySelector("[data-button-key] > span")?.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(text);
    const out = [...range.getClientRects()].some(
      (piece) =>
        piece.width > 0 &&
        (piece.left < box.left - 0.5 ||
          piece.right > box.right + 0.5 ||
          piece.top < box.top - 0.5 ||
          piece.bottom > box.bottom + 0.5 ||
          (key !== undefined && overlaps(piece, key))),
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

/** The shown card's default button. */
function recommended(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `${SHOWN_ENTRY} [data-card-actions] button[data-card-choice][data-card-action-default]`,
  );
  if (!button) throw new Error("The shown card drew no default");
  return button;
}

/** The labels of the other choices drawn on the default's line. */
function besideDefault(): string[] {
  const line = (button: Element) => Math.round(button.getBoundingClientRect().top);
  const own = recommended();
  return labels()
    .filter(({ button }) => button !== own && line(button) === line(own))
    .map(({ text }) => text.textContent ?? "");
}

/** Opens the window with Windows keys, seeded with the cards; a file opens one window. */
async function windowWith() {
  const home = subscribed(await seededHome({ cards: CARDS }));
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
}

/** Shows `card` at rest and returns what its footer breaks and the keys it draws. */
async function broken(card: (typeof CARDS)[number], at: string) {
  await showCard(card.title);
  await bodyDrawn(card.title);
  await document.fonts.ready;
  await stageAtRest();
  return {
    at: `${card.title} at the ${at}`,
    split: splitWords(),
    spilled: spilled(),
    past: pastTheCard(),
    beside: besideDefault(),
    keys: keysDrawn(),
    ...(card.id === "footer-words-test" ? { testNameBroken: testNameBroken() } : {}),
  };
}

/**
 * What a footer that breaks nothing reads at `width`: the company BESIDE
 * expects, or any; its keys as listed; and, on its card, the test name broken.
 */
function whole(
  reading: Awaited<ReturnType<typeof broken>>,
  card: (typeof CARDS)[number],
  width: "usual" | "narrowest",
) {
  const beside = BESIDE[card.id]?.[width];
  return {
    at: reading.at,
    split: [],
    spilled: [],
    past: [],
    beside: beside ?? (reading.beside.length > 0 ? reading.beside : ["another choice"]),
    keys: keysListed(card),
    ...(card.id === "footer-words-test" ? { testNameBroken: true } : {}),
  };
}

/** The label of the footer choice holding the focus, if one does. */
function focusedLabel(): string | undefined {
  const focused = labels().find(({ button }) => button === document.activeElement);
  return focused?.text.textContent ?? undefined;
}

/** Takes the shown card to the narrowest width with its right edge's Home key; a card keeps its own dragged width. */
async function narrowest() {
  const edge = document.querySelector<HTMLElement>('[data-card-layer] [data-card-edge="right"]');
  if (!edge) throw new Error("The shown card drew no right edge");
  edge.focus();
  await userEvent.keyboard("{Home}");
  const layer = document.querySelector("[data-card-layer]") as Element;
  await expect.poll(() => layer.getBoundingClientRect().width).toBeCloseTo(CARD_DRAG_MIN, 0);
}

test("on Windows a three-choice decision keeps each footer word whole inside its button and its default beside a choice where one fits, at the usual card, a smaller window and the narrowest; as the row reflows each choice keeps its key, a focused choice its focus, and Tab follows the drawn rows", async () => {
  await windowWith();
  for (const card of CARDS) {
    const usual = await broken(card, "usual card");
    expect(usual).toEqual(whole(usual, card, "usual"));

    await page.viewport(960, 640);
    const smaller = await broken(card, "usual card in a 960 by 640 window");
    expect(smaller).toEqual(whole(smaller, card, "usual"));

    if (card.id === "footer-words-installer") {
      // A window this narrow gives the card less room than the narrowest
      // drag, so the default's company changes while it holds the focus.
      const focused = recommended();
      focused.focus();
      await page.viewport(500, 640);
      const layer = document.querySelector("[data-card-layer]") as Element;
      await expect.poll(() => layer.getBoundingClientRect().width).toBeLessThan(CARD_DRAG_MIN);
      await stageAtRest();
      await expect.poll(() => besideDefault()).toEqual(BESIDE[card.id]?.narrowest);
      expect({
        same: recommended() === focused,
        focused: document.activeElement === focused,
        keys: keysDrawn(),
      }).toEqual({ same: true, focused: true, keys: keysListed(card) });

      // The drawn rows: Skip on the first; Open the log, then the default, on the second.
      labels()
        .find(({ text }) => text.textContent === "Skip installer_signing_check")
        ?.button.focus();
      const tabbed = [focusedLabel()];
      for (const shift of [false, false, true, true]) {
        await userEvent.tab({ shift });
        tabbed.push(focusedLabel());
      }
      expect(tabbed).toEqual([
        "Skip installer_signing_check",
        "Open the log",
        "Rerun installer_signing_check",
        "Open the log",
        "Skip installer_signing_check",
      ]);
    }
    await page.viewport(APP_WINDOW.width, APP_WINDOW.height);

    await narrowest();
    const least = await broken(card, "narrowest card");
    expect(least).toEqual(whole(least, card, "narrowest"));
  }
});
