import { expect, type Page, test } from "@playwright/test";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";

/**
 * The captain's ask: nothing in the middle of the window moves any more. The
 * crew's ring is not drawn at all, the first mate holds one settled picture
 * while a turn runs and after it, and the mark beside the last turn's words
 * is a still ember while the turn runs instead of a spinning one.
 */

const WINDOW = { width: 1280, height: 900 };
const FIRSTMATE = 'canvas[aria-label^="First mate"]';

/** The first mate's drawn picture, as the canvas pixels it just drew. */
function firstmatePicture(page: Page): Promise<string> {
  return page.evaluate((selector) => {
    const canvas = document.querySelector<HTMLCanvasElement>(selector);
    if (!canvas) throw new Error("the stage draws no first mate");
    return canvas.toDataURL("image/png");
  }, FIRSTMATE);
}

/**
 * Whether the first mate has drawn anything at all: an undrawn canvas yields
 * the same pixels at every reading, so a still picture and a missing one read
 * alike without this.
 */
function firstmateDrawn(page: Page): Promise<boolean> {
  return page.evaluate((selector) => {
    const canvas = document.querySelector<HTMLCanvasElement>(selector);
    if (!canvas) return false;
    const blank = document.createElement("canvas");
    blank.width = canvas.width;
    blank.height = canvas.height;
    return canvas.toDataURL("image/png") !== blank.toDataURL("image/png");
  }, FIRSTMATE);
}

/**
 * How often the drawn picture changes across a stretch of time, read close
 * enough together that a moving picture changes at every reading. One that is
 * still changes only when the first mate's own state does - a cut between two
 * stills, never a frame-by-frame drift.
 */
async function pictureChanges(page: Page, samples = 10, gapMs = 100): Promise<number> {
  expect(await firstmateDrawn(page)).toBe(true);
  let previous = await firstmatePicture(page);
  let changes = 0;
  for (let i = 1; i < samples; i++) {
    await page.waitForTimeout(gapMs);
    const next = await firstmatePicture(page);
    if (next !== previous) changes++;
    previous = next;
  }
  return changes;
}

/** The mark beside the last turn's words: ember, still, and its state. */
function markReading(page: Page) {
  return page.evaluate(() => {
    const mark = document.querySelector("[data-last-turn-mark]");
    if (!mark) return null;
    return {
      working: mark.hasAttribute("data-working"),
      colour: getComputedStyle(mark).color,
      ember: getComputedStyle(document.documentElement).getPropertyValue("--hot").trim(),
      animations: mark.getAnimations().length,
      rotate: getComputedStyle(mark).rotate,
    };
  });
}

/** What the middle of the window draws: one canvas, no crew. */
function middleReading(page: Page) {
  return page.evaluate(() => ({
    stageCanvases: document.querySelectorAll("[data-character-frame] canvas").length,
    crewScenes: document.querySelectorAll("[data-crew-scene]").length,
    crewLayers: document.querySelectorAll("canvas[data-crew-layer]").length,
    crewFormations: document.querySelectorAll("[data-crew-formation]").length,
  }));
}

test("the middle of the window draws the first mate alone, holding one still picture", async () => {
  test.setTimeout(180_000);
  const app = await launchApp({ withMockProvider: true });
  try {
    const { page } = app;
    await resizeWindow(app.app, page, WINDOW);
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} Count the rivets`);
    await input.press("Enter");

    // While the turn runs: the mark is ember and turns no more. The first
    // mate's own turn can be over in a second, so the mark is read in a tight
    // loop from the moment the message goes rather than polled in steps.
    const working = await workingMark(page);
    expect(working).not.toBeNull();
    expect(working?.animations).toBe(0);
    expect(working?.rotate).toBe("none");
    expect(working?.colour).toBe(cssColour(working?.ember ?? ""));
    expect(await pictureChanges(page)).toBeLessThanOrEqual(1);

    // The middle holds one canvas: the crew's ring, names and marks are gone.
    expect(await middleReading(page)).toEqual({
      stageCanvases: 1,
      crewScenes: 0,
      crewLayers: 0,
      crewFormations: 0,
    });

    // At rest the mark keeps the accent colour and still animates nothing,
    // and the picture the turn's end drew holds still too.
    await expect
      .poll(async () => (await markReading(page))?.working, { timeout: 120_000 })
      .toBe(false);
    expect((await markReading(page))?.animations).toBe(0);
    // The still the turn's end draws lands a commit later than the mark's
    // state, so the reading starts once that picture has been drawn.
    await page.waitForTimeout(600);
    expect(await pictureChanges(page)).toBeLessThanOrEqual(1);
  } finally {
    await app.close();
  }
});

/** The mark's reading the first moment a turn runs, or null if none did. */
async function workingMark(page: Page, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const reading = await markReading(page);
    if (reading?.working) return reading;
    // Still far under the turn's length, and it keeps a minute of waiting from
    // asking the window for its mark hundreds of times a second.
    await page.waitForTimeout(25);
  }
  return null;
}

/** `#rrggbb` as the browser reports a computed colour. */
function cssColour(hex: string): string {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}
