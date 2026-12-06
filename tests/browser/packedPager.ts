import { expect } from "vitest";
import { page, userEvent } from "vitest/browser";
import { MAXIMIZE_LABEL } from "../../src/renderer/src/design/cards/cardSizeWords";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, shownEntry, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * The captain's packed layout (INA-36): the page arrows, the list switch and
 * the new count stand in the shown card's top row, outside the card's
 * drawing, clear of its corner buttons, and the task's title beside the
 * chips stays readable, in either reading direction.
 */

const TITLES = ["The meter row reads on first paint", "A second note", "A third note"];
const TASK_TITLE = "Re-record hero shots that rush new viewers";
/** A window whose card is the narrowest the stack draws: 560 px wide. */
const NARROW_WINDOW = { width: 640, height: 800 };
const BODY = "<p>A short note.</p>";

const rect = (element: Element | null | undefined, name: string) => {
  if (!element) throw new Error(`The card draws no ${name}`);
  return element.getBoundingClientRect();
};

/** Draws the stack of notes in a window reading `direction` and checks its top row. */
export async function checkPagerClearOfCorner(direction: "ltr" | "rtl", more = 0) {
  // `more` extra notes make the page number two digits wide ("1 / 12").
  const titles = [...TITLES, ...Array.from({ length: more }, (_, at) => `Another note ${at + 4}`)];
  const home = subscribed(await seededHome({ titles, taskTitle: TASK_TITLE, body: BODY }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(NARROW_WINDOW.width, NARROW_WINDOW.height);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLES[0], exact: true })).toBeVisible();
  await bodyDrawn(TITLES[0] ?? "");
  await stageAtRest();
  // The language sets the direction when the window opens; a test sets it
  // after, then pages away and back so the stack places the pager again.
  document.documentElement.setAttribute("dir", direction);
  await userEvent.click(page.getByRole("button", { name: "Next card", exact: true }));
  await expect.element(page.getByRole("region", { name: TITLES[1], exact: true })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Previous card", exact: true }));
  await expect.element(page.getByRole("region", { name: TITLES[0], exact: true })).toBeVisible();
  await bodyDrawn(TITLES[0] ?? "");
  await stageAtRest();
  expect(document.documentElement.dir, "the window reads the direction asked").toBe(direction);

  const entry = shownEntry();
  const clear = (when: string) => {
    const card = rect(entry?.querySelector("[data-response-card]"), "card");
    // The pager, with the switch and the count that hang beside its arrows.
    const parts = [...document.querySelectorAll("[data-card-pager], [data-card-pager] *")]
      .map((each) => each.getBoundingClientRect())
      .filter((box) => box.width > 0);
    const pagerLeft = Math.min(...parts.map((box) => box.left));
    const pagerRight = Math.max(...parts.map((box) => box.right));
    const pagerTop = Math.min(...parts.map((box) => box.top));
    const buttons = [...(entry?.querySelectorAll("[data-card-corner] button") ?? [])].map((each) =>
      each.getBoundingClientRect(),
    );
    expect(pagerTop, `the pager is inside the card's top, ${when}`).toBeGreaterThanOrEqual(
      card.top,
    );
    expect(pagerLeft, `the pager is inside the card, ${when}`).toBeGreaterThanOrEqual(card.left);
    expect(pagerRight, `the pager is inside the card, ${when}`).toBeLessThanOrEqual(card.right);
    for (const button of buttons)
      expect(
        pagerRight <= button.left || pagerLeft >= button.right,
        `${when}: the pager (${pagerLeft} to ${pagerRight}) clears the corner button at ${button.left} to ${button.right}`,
      ).toBe(true);
    // The room the corner keeps for the pager holds the pager and the air
    // before the corner's buttons (CardStack's PAGER_CORNER_GAP, 8px).
    const room = Number.parseFloat(
      getComputedStyle(document.querySelector("[data-card-envelope]") as Element).getPropertyValue(
        "--pager-room",
      ),
    );
    expect(room - 8, `${when}: the corner keeps room for the whole pager`).toBeGreaterThanOrEqual(
      pagerRight - pagerLeft - 0.5,
    );
    // Nothing the head says runs under the pager either.
    const pagerBottom = Math.max(...parts.map((box) => box.bottom));
    const words = [...(entry?.querySelectorAll("[data-card-head] *") ?? [])].filter(
      (each) => each.children.length === 0 && (each.textContent ?? "").trim() !== "",
    );
    for (const word of words) {
      const box = word.getBoundingClientRect();
      if (box.width === 0 || box.bottom <= pagerTop || box.top >= pagerBottom) continue;
      expect(
        box.right <= pagerLeft + 0.5 || box.left >= pagerRight - 0.5,
        `${when}: "${word.textContent}" (${box.left} to ${box.right}) stays clear of the pager (${pagerLeft} to ${pagerRight})`,
      ).toBe(true);
    }
    return pagerTop;
  };
  const pagerTop = clear("at the card's usual size");
  const meta = entry?.querySelector<HTMLElement>("[data-card-meta]");

  // The title beside the chip keeps twelve characters at least: below that
  // the chip moves under it, never cutting it to a letter.
  const probe = document.createElement("span");
  probe.style.cssText = "display:block;width:12ch;height:0;";
  meta?.parentElement?.append(probe);
  const twelve = probe.getBoundingClientRect().width;
  probe.remove();
  expect(
    meta?.clientWidth ?? 0,
    "the task's title keeps room beside the chip",
  ).toBeGreaterThanOrEqual(Math.min(twelve, meta?.scrollWidth ?? 0) - 1);
  const head = rect(entry?.querySelector("[data-card-head]"), "head");
  expect(pagerTop, "the pager stays in the head's rows").toBeLessThan(head.bottom);

  // A maximized card places the pager by the same rule.
  const maximize = page.getByRole("button", { name: MAXIMIZE_LABEL, exact: true }).query();
  (maximize as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => document.querySelector("[data-card-layer][data-card-maximized]") !== null)
    .toBe(true);
  await stageAtRest();
  clear("maximized");
}
