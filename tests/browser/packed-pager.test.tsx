import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, shownEntry, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * The captain's packed layout (INA-36): the page arrows stand in the shown
 * card's top row, outside the card's drawing, left of its search and size
 * buttons, and the task's title beside the chips stays readable.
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

test("the pager stands in the card's top row clear of the corner buttons and the task's title", async () => {
  const home = subscribed(await seededHome({ titles: TITLES, taskTitle: TASK_TITLE, body: BODY }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(NARROW_WINDOW.width, NARROW_WINDOW.height);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLES[0], exact: true })).toBeVisible();
  await bodyDrawn(TITLES[0] ?? "");
  await stageAtRest();

  const entry = shownEntry();
  const card = rect(entry?.querySelector("[data-response-card]"), "card");
  const pager = rect(document.querySelector("[data-card-pager] > div"), "pager");
  const buttons = [...(entry?.querySelectorAll("[data-card-corner] button") ?? [])].map((each) =>
    each.getBoundingClientRect(),
  );
  const first = buttons.reduce((left, box) => Math.min(left, box.left), Number.POSITIVE_INFINITY);
  const meta = entry?.querySelector<HTMLElement>("[data-card-meta]");

  expect(pager.top, "the pager is inside the card's top").toBeGreaterThanOrEqual(card.top);
  expect(pager.right, "the pager ends before the corner's buttons").toBeLessThanOrEqual(first);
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
  expect(pager.top, "the pager stays in the head's rows").toBeLessThan(head.bottom);
});
