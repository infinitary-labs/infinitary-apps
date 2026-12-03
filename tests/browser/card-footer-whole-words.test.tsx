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
 * every button stays inside the card.
 */

/** The reported card, and a plan decision whose own declining choice makes three. */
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
];

/** Each word of the shown card's footer choices that is drawn across two lines, with its button's label. */
function splitWords(): string[] {
  const buttons = document.querySelectorAll<HTMLButtonElement>(
    `${SHOWN_ENTRY} [data-card-actions] button[data-card-choice]`,
  );
  return [...buttons].flatMap((button) => {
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
    return [...(text.textContent ?? "").matchAll(/\S+/g)].flatMap((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      const lines = new Set(
        [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)),
      );
      return lines.size > 1 ? [`${word[0]} in ${text.textContent}`] : [];
    });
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

test("on Windows a three-choice decision keeps each footer word whole, at the usual card and the narrowest", async () => {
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
  home["inf:keyboard:panels"] = (panels: never) => keymap.setPanels(panels);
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
    return { at: `${title} at the ${at} card`, split: splitWords(), past: pastTheCard() };
  }

  for (const card of CARDS) {
    const usual = await broken(card.title, "usual");
    const keys = document.querySelectorAll(
      `${SHOWN_ENTRY} [data-card-actions] [data-card-choice] [data-button-key]`,
    );
    expect([...keys].map((key) => key.textContent)).toEqual(["Ctrl+3", "Ctrl+2", "Ctrl+1"]);
    expect(usual).toEqual({ at: usual.at, split: [], past: [] });

    // A card keeps its own dragged width; the right edge's Home key takes it to the narrowest.
    const edge = document.querySelector<HTMLElement>('[data-card-layer] [data-card-edge="right"]');
    if (!edge) throw new Error("The shown card drew no right edge");
    edge.focus();
    await userEvent.keyboard("{Home}");
    const layer = document.querySelector("[data-card-layer]") as Element;
    await expect.poll(() => layer.getBoundingClientRect().width).toBeCloseTo(CARD_DRAG_MIN, 0);
    const narrowest = await broken(card.title, "narrowest");
    expect(narrowest).toEqual({ at: narrowest.at, split: [], past: [] });
  }
});
