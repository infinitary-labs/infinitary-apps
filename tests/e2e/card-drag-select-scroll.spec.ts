// Intent: selecting a long card's text by a mouse drag scrolls the card as needed, so the whole
// body can be selected and copied, not only the part in view.
import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { cardScroller, showCard, stageAtRest } from "./stack";

const lines = Array.from(
  { length: 12 },
  (_, i) => `Line ${i + 1} of the section: confirm the release checks before publishing.`,
);
const long = ["Before", "During", "After", "Later"]
  .map((h) => `<h2>${h}</h2>${lines.map((c) => `<p>${c}</p>`).join("")}`)
  .join("");

const TITLE = "Long card to copy";

async function openLongCard() {
  const userDataDir = scratchDir("infinitary-select-scroll-");
  const db = openDatabase(userDataDir);
  new CardStore(db).upsert({
    id: "long-copy",
    title: TITLE,
    author: "firstmate",
    meta: "firstmate",
    body: long,
    actions: [],
    status: "ready",
    priority: 20,
    createdAt: Date.now(),
  });
  db.close();
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  const { page } = launched;
  await showCard(page, TITLE);
  const scroller = cardScroller(page);
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await stageAtRest(page);
  const edge = await scroller.boundingBox();
  const first = await cardBody(page, TITLE).locator("h2").first().boundingBox();
  if (!edge || !first) throw new Error("the card is not laid out");
  return { ...launched, scroller, edge, first, body: cardBody(page, TITLE).locator("body") };
}

const text = (s: string) => s.replace(/\s+/g, " ").trim();

test("dragging a selection past the edge of a long card scrolls it and selects the whole body", async () => {
  test.setTimeout(120_000);
  const { page, close, scroller, edge, first, body } = await openLongCard();
  try {
    const full = text(await body.evaluate((b) => (b as HTMLElement).innerText));
    await page.mouse.move(first.x + 2, first.y + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(first.x + 40, edge.y + edge.height / 2, { steps: 8 });
    // Held below the card, nudged as a hand does; Chromium sends no move while a hand holds still.
    for (let i = 0; i < 40; i++) {
      await page.mouse.move(first.x + 80 + (i % 2), edge.y + edge.height + 20);
      await page.waitForTimeout(50);
    }
    await page.mouse.up();

    await expect
      .poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThan(2);
    const selected = text(await body.evaluate(() => String(getSelection())));
    expect(selected.endsWith(full.slice(-80))).toBe(true);
    expect(selected.length).toBeGreaterThan(full.length - 100);
  } finally {
    await close();
  }
});

test("a press inside a scrolled card, and a drag that returns inside it, leave the card where it is", async () => {
  test.setTimeout(120_000);
  const { page, close, scroller, edge, body } = await openLongCard();
  try {
    const rest = await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
      return el.scrollTop;
    });
    const middle = { x: edge.x + 120, y: edge.y + edge.height / 2 };
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(rest);

    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await page.mouse.move(middle.x + 40, edge.y + edge.height + 20, { steps: 4 });
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(rest);
    await page.mouse.move(middle.x + 40, edge.y + edge.height / 2, { steps: 8 });
    await page.waitForTimeout(300);
    const back = await scroller.evaluate((el) => el.scrollTop);
    const selection = await body.evaluate(() => String(getSelection()).length);
    await page.waitForTimeout(600);
    await page.mouse.move(middle.x + 41, edge.y + edge.height / 2);
    await page.mouse.up();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(back);
    expect(await body.evaluate(() => String(getSelection()).length)).toBeLessThan(selection + 100);
  } finally {
    await close();
  }
});
