// Intent: selecting a long card's text by a mouse drag scrolls the card as needed, so the whole
// body can be selected and copied, not only the part in view.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { cardScroller, showCard, stageAtRest } from "./stack";
import { DISPOSABLE_DESKTOP } from "./windowMenu";

const PARK_POINTER = fileURLToPath(new URL("../../scripts/park-pointer.ts", import.meta.url));

type Point = { x: number; y: number };
type PointerAction =
  | ({ name: "pointerMove" | "pointerDown" | "pointerUp"; button?: 0 } & Point)
  | { name: "pause"; duration: number };

async function playPointer(page: Page, actions: PointerAction[]): Promise<void> {
  await page.evaluate(
    (sequence) =>
      new Promise<void>((resolve, reject) => {
        const bench = (
          window as unknown as {
            chrome?: {
              gpuBenchmarking?: {
                pointerActionSequence: (actions: unknown, done: () => void) => boolean;
              };
            };
          }
        ).chrome?.gpuBenchmarking;
        if (!bench) return reject(new Error("Launch with gpuBenchmarking to move the pointer"));
        bench.pointerActionSequence([{ source: "mouse", actions: sequence }], resolve);
      }),
    actions,
  );
}

function slideSteps(from: Point, to: Point, steps: number): PointerAction[] {
  return Array.from({ length: steps }, (_, i) => {
    const t = (i + 1) / steps;
    return {
      name: "pointerMove" as const,
      x: Math.round(from.x + (to.x - from.x) * t),
      y: Math.round(from.y + (to.y - from.y) * t),
    };
  });
}

const lines = Array.from(
  { length: 12 },
  (_, i) => `Line ${i + 1} of the section: confirm the release checks before publishing.`,
);
const long = ["Before", "During", "After", "Later"]
  .map((h) => `<h2>${h}</h2>${lines.map((c) => `<p>${c}</p>`).join("")}`)
  .join("");

const picture = (alt: string, fill: string) =>
  `<img alt="${alt}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='120'%3E%3Crect width='320' height='120' fill='%23${fill}'/%3E%3C/svg%3E">`;
const comparePair = `<figure data-inf-compare>${picture("Before", "2a8fbd")}${picture("After", "bd8f2a")}</figure>`;

const TITLE = "Long card to copy";

async function openLongCard(content = long) {
  const userDataDir = scratchDir("infinitary-select-scroll-");
  const db = openDatabase(userDataDir);
  new CardStore(db).upsert({
    id: "long-copy",
    title: TITLE,
    author: "firstmate",
    meta: "firstmate",
    body: content,
    actions: [],
    status: "ready",
    priority: 20,
    createdAt: Date.now(),
  });
  db.close();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    gpuBenchmarking: true,
    ownScreen: true,
  });
  const { app, page } = launched;
  await showCard(page, TITLE);
  const scroller = cardScroller(page);
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await stageAtRest(page);
  const edge = await scroller.boundingBox();
  const first = await cardBody(page, TITLE).locator("h2").first().boundingBox();
  if (!edge || !first) throw new Error("the card is not laid out");
  if (DISPOSABLE_DESKTOP) {
    // On a disposable Linux desktop, park the virtual screen's real X pointer over the card
    // before Chromium's synthetic mouse plays, never moving a developer's pointer elsewhere.
    const info = await app.evaluate(({ BrowserWindow }) => ({
      display: process.env.DISPLAY,
      bounds: BrowserWindow.getAllWindows()[0]?.getContentBounds(),
    }));
    if (info.display && info.bounds) {
      const x = Math.round(info.bounds.x + edge.x + edge.width / 2);
      const y = Math.round(info.bounds.y + edge.y + edge.height / 2);
      const park = spawnSync(process.execPath, [PARK_POINTER, String(x), String(y)], {
        env: { ...process.env, DISPLAY: info.display },
        encoding: "utf8",
      });
      if (park.status !== 0)
        throw new Error(
          `The pointer did not park on ${info.display}: ${park.stderr || park.error}`,
        );
    }
  }
  return { ...launched, scroller, edge, first, body: cardBody(page, TITLE).locator("body") };
}

const text = (s: string) => s.replace(/\s+/g, " ").trim();

test("dragging a selection past the edge of a long card scrolls it and selects the whole body", async () => {
  test.setTimeout(120_000);
  const { page, close, scroller, edge, first, body } = await openLongCard();
  try {
    const full = text(await body.evaluate((b) => (b as HTMLElement).innerText));
    const start = { x: Math.round(first.x + 2), y: Math.round(first.y + first.height / 2) };
    const mid = { x: Math.round(first.x + 40), y: Math.round(edge.y + edge.height / 2) };
    const below = { x: Math.round(first.x + 80), y: Math.round(edge.y + edge.height + 20) };
    await playPointer(page, [
      { name: "pointerMove", ...start },
      { name: "pointerDown", ...start, button: 0 },
      ...slideSteps(start, mid, 8),
      ...slideSteps(mid, below, 4),
      { name: "pause", duration: 2500 },
      { name: "pointerUp", ...below, button: 0 },
    ]);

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

test("a press inside a scrolled card, a drag that returns inside it, and a slider drag leave the card where it is", async () => {
  test.setTimeout(120_000);
  const { page, close, scroller, edge, body } = await openLongCard(`${comparePair}${long}`);
  try {
    const rest = await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
      return el.scrollTop;
    });
    const middle = { x: Math.round(edge.x + 120), y: Math.round(edge.y + edge.height / 2) };
    await playPointer(page, [
      { name: "pointerMove", ...middle },
      { name: "pointerDown", ...middle, button: 0 },
      { name: "pause", duration: 400 },
      { name: "pointerUp", ...middle, button: 0 },
    ]);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(rest);

    const below = { x: middle.x + 40, y: Math.round(edge.y + edge.height + 20) };
    const backInside = { x: middle.x + 40, y: Math.round(edge.y + edge.height / 2) };
    await scroller.evaluate((el) => {
      const store = el as HTMLElement & { __lastScrollAt?: number };
      store.__lastScrollAt = 0;
      el.addEventListener("scroll", () => {
        store.__lastScrollAt = performance.now();
      });
    });
    await playPointer(page, [
      { name: "pointerMove", ...middle },
      { name: "pointerDown", ...middle, button: 0 },
      ...slideSteps(middle, below, 4),
      { name: "pause", duration: 400 },
      ...slideSteps(below, backInside, 8),
      { name: "pause", duration: 600 },
      { name: "pointerUp", ...backInside, button: 0 },
    ]);
    const settled = await scroller.evaluate((el) => ({
      scrollTop: el.scrollTop,
      quietMs:
        performance.now() - ((el as HTMLElement & { __lastScrollAt?: number }).__lastScrollAt ?? 0),
    }));
    expect(settled.scrollTop).toBeGreaterThan(rest);
    expect(settled.quietMs).toBeGreaterThan(350);

    // Dragging a Before/After compare slider past the card's edge must neither scroll nor extend selection.
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    const stage = cardBody(page, TITLE).getByRole("slider");
    await expect(stage).toBeVisible();
    const box = await stage.boundingBox();
    if (!box) throw new Error("compare slider is not laid out");
    const keptSelection = await body.evaluate(() => String(getSelection()));
    expect(keptSelection.length).toBeGreaterThan(0);
    const sliderCenter = {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
    };
    const sliderBelow = { x: sliderCenter.x, y: Math.round(edge.y + edge.height + 20) };
    await playPointer(page, [
      { name: "pointerMove", ...sliderCenter },
      { name: "pointerDown", ...sliderCenter, button: 0 },
      ...slideSteps(sliderCenter, sliderBelow, 4),
      { name: "pause", duration: 500 },
      { name: "pointerUp", ...sliderBelow, button: 0 },
    ]);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
    expect(await body.evaluate(() => String(getSelection()))).toBe(keptSelection);
  } finally {
    await close();
  }
});
