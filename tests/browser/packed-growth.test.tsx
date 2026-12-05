import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, inCardBody, shownEntry, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * The packed layout lets a card end at its words, so a body that draws
 * taller after the card shows must take the card up to its cap: the card
 * watches the body's content, including content that mounts after it shows
 * (INA-36, the review of its first build).
 */

const TITLES = ["The meter row reads on first paint", "A second note", "A third note"];
const TASK_TITLE = "Re-record hero shots that rush new viewers";
const NARROW_WINDOW = { width: 640, height: 800 };
const rect = (element: Element | null | undefined, name: string) => {
  if (!element) throw new Error(`The card draws no ${name}`);
  return element.getBoundingClientRect();
};

const FIGURE = "A drawing that grows";
const DRAWING = `<p>A drawing.</p><figure aria-label="${FIGURE}"><svg viewBox="0 0 510 100" width="100%" role="img" aria-label="${FIGURE}"><rect width="510" height="100" style="fill:var(--accent)"/></svg></figure>`;

test("a body that grows after its card shows takes the card up to its cap", async () => {
  const home = subscribed(
    await seededHome({ titles: TITLES, taskTitle: TASK_TITLE, body: DRAWING }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(NARROW_WINDOW.width, NARROW_WINDOW.height);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLES[0], exact: true })).toBeVisible();
  await bodyDrawn(TITLES[0] ?? "");
  await stageAtRest();

  await inCardBody(
    TITLES[0] ?? "",
    (height) => {
      const svg = document.querySelector<SVGSVGElement>("svg[role=img]");
      if (!svg) throw new Error("The card drew no drawing");
      svg.viewBox.baseVal.height = height;
      svg.firstElementChild?.setAttribute("height", String(height));
      return null;
    },
    2 * innerHeight,
  );
  const cap = () => rect(document.querySelector("[data-card-envelope]"), "stack").height;
  const card = () => rect(shownEntry()?.querySelector("[data-response-card]"), "card").height;
  await expect.poll(() => Math.abs(cap() - card()), { timeout: 5000 }).toBeLessThanOrEqual(3);
});
