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
 * than the English column. In the card list, waiting and put aside, every chip
 * keeps the row's gap before its key, every key and title lines up, and none
 * moves as a reply turns a chip to Answering or its answer turns it back
 * (standing direction: "avoid layout shift where possible").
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
  const chip = row.querySelector("[data-card-kind]")?.firstElementChild;
  const title = key?.nextElementSibling;
  if (!key || !chip || !title) throw new Error("A list row drew no chip, key or title");
  return {
    words: chip.textContent ?? "",
    gap: key.getBoundingClientRect().left - chip.getBoundingClientRect().right,
    key: key.getBoundingClientRect().left,
    title: title.getBoundingClientRect().left,
  };
}

test("a long language's Answering chip keeps the list's gap, and no row moves as it comes and goes", async () => {
  const seeded = subscribed(await seededHome({ waiting: WAITING, aside: ASIDE }));
  const prefs = seeded["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const cards = seeded["inf:cards:list"] as Card[];
  const home = {
    ...seeded,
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

  const answering = inLanguage(LANGUAGE, () => m.uiCardKindAnswering());
  /** Every row, once `count` of them read Answering. */
  const drawnWith = async (count: number) => {
    await expect
      .poll(() => rows().filter((row) => placed(row).words === answering).length)
      .toBe(count);
    return rows().map(placed);
  };
  const columns = (drawn: ReturnType<typeof placed>[]) =>
    drawn.map(({ key, title }) => ({ key, title }));

  const before = await drawnWith(0);
  bridge.push(
    "inf:cards",
    cards.map((card) =>
      REPLIED.includes(card.id)
        ? { ...card, awaiting: "answer" as const, sentBackAt: Date.now() }
        : card,
    ),
  );
  const during = await drawnWith(REPLIED.length);
  for (const row of during)
    expect(row.gap, `${row.words} keeps clear of its key`).toBeGreaterThanOrEqual(GAP - 0.5);
  expect(new Set(during.map((row) => row.key)).size, "every key starts in line").toBe(1);
  expect(new Set(during.map((row) => row.title)).size, "every title starts in line").toBe(1);
  expect(columns(during), "a reply moves no key or title").toEqual(columns(before));

  bridge.push("inf:cards", cards);
  expect(columns(await drawnWith(0)), "nor does its answer").toEqual(columns(before));
});
