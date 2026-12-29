import type { Card } from "@shared/cards";
import type { InvokeResponse } from "@shared/ipc";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { inLanguage } from "../../src/shared/i18n/current";
import * as m from "../../src/shared/i18n/messages.generated";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack } from "./stack";
import { openWindow } from "./window";

/**
 * A replied card's Answering chip (#1244) in a language whose word is longer
 * than the English column: in the card list, waiting and put aside, every
 * chip keeps the row's gap before its key, and every key and title lines up.
 */
const LANGUAGE = "es";
const WAITING = ["Pick the release window", "Ship the rate limit fix today?"];
const ASIDE = ["Rename the settings rows?", "Drop the beta flag?"];
/** One card replied under on the stage and one put aside. */
const REPLIED = ["chips-1", "chips-3"];
/** The row's gap between its columns, `--space-3`. */
const GAP = 12;

const rows = () => [
  ...document.querySelectorAll<HTMLElement>(
    "[data-card-list-resting] :is([role=option], [data-list-aside-row])",
  ),
];

/** Where a row draws its chip, its key and its title, in px from the window's left. */
function placed(row: HTMLElement) {
  const key = row.querySelector<HTMLElement>("[data-list-row-key]");
  const chip = key?.previousElementSibling?.firstElementChild;
  const title = key?.nextElementSibling;
  if (!key || !chip || !title) throw new Error("A list row drew no chip, key or title");
  return {
    words: chip.textContent ?? "",
    gap: key.getBoundingClientRect().left - chip.getBoundingClientRect().right,
    key: Math.round(key.getBoundingClientRect().left),
    title: Math.round(title.getBoundingClientRect().left),
  };
}

test("a long language's Answering chip keeps the list's gap before its key, and every row lines up", async () => {
  const seeded = subscribed(await seededHome({ waiting: WAITING, aside: ASIDE }));
  const prefs = seeded["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const home = {
    ...seeded,
    "inf:cards:list": (seeded["inf:cards:list"] as Card[]).map((card) =>
      REPLIED.includes(card.id)
        ? { ...card, awaiting: "answer" as const, sentBackAt: Date.now() }
        : card,
    ),
    "inf:shell:preferences": {
      ...prefs,
      appearance: { ...prefs.appearance, language: LANGUAGE, cardView: "list" as const },
    },
  };
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await openWindow(bridge);
  await expect.poll(() => rows().length).toBe(WAITING.length);
  const fold = document.querySelector<HTMLElement>("[data-card-list-aside] > button");
  if (!fold) throw new Error("The list drew no line for the cards put aside");
  await userEvent.click(fold);
  await expect.poll(() => rows().length).toBe(WAITING.length + ASIDE.length);
  await document.fonts.ready;

  const drawn = rows().map(placed);
  const answering = inLanguage(LANGUAGE, () => m.uiCardKindAnswering());
  expect(drawn.filter((row) => row.words === answering)).toHaveLength(REPLIED.length);
  for (const row of drawn)
    expect(row.gap, `${row.words} keeps clear of its key`).toBeGreaterThanOrEqual(GAP - 0.5);
  expect(new Set(drawn.map((row) => row.key)).size, "every key starts in line").toBe(1);
  expect(new Set(drawn.map((row) => row.title)).size, "every title starts in line").toBe(1);
});
