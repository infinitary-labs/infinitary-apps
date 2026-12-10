import { expect, type Page, test } from "@playwright/test";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { promptInput } from "./prompt";
import {
  lastTurnWords,
  SALUTE_PROMPT_MARKER,
  SLOW_CLOSE_PROMPT_MARKER,
} from "./scenarios/lastTurnWords";
import { settingRow } from "./settings";

/**
 * The captain's answers on the ring (docs/crew-orbits.md, "Showing and hiding
 * the crew"): able to enable it via settings and disable it as well, and with
 * the ring on the first mate keeps one still frame and the mark beside Working
 * never spins while the ring's own crew still move. One switch in Settings →
 * Appearance; the crew's ring is drawn by default, and switching it off leaves
 * the middle still with no ring at all.
 */

const WINDOW = { width: 1280, height: 900 };
const FIRSTMATE = 'canvas[aria-label^="First mate"]';

/** What the middle draws: the ring's own layers, and the first mate's canvas. */
function middleReading(page: Page) {
  return page.evaluate(() => ({
    crewLayers: document.querySelectorAll("canvas[data-crew-layer]").length,
    crewScenes: document.querySelectorAll("[data-crew-scene]").length,
    stageCanvases: document.querySelectorAll("[data-character-frame] canvas").length,
  }));
}

/**
 * Whether the first mate has painted anything: an undrawn canvas yields the
 * same pixels as a blank one, so the off state's one picture is read this way
 * rather than by the canvas merely existing (tests/e2e/crew.ts,
 * `waitForFirstmateIdle`).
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
 * The saved switch, as the window's own look holds it: the look carries
 * `showCrew` only while the crew animation is off, so a drawn crew reads as
 * the absence of the off state (docs/saved-data-compatibility.md, the
 * `crew-animation` row).
 */
function savedShowCrew(page: Page): Promise<boolean | undefined> {
  return page.evaluate(async () => (await window.infinitary.settings.getAppearance()).showCrew);
}

/**
 * The crew animation switch, as a person reads it, with Settings closed again
 * so the middle draws while the test looks at it.
 */
async function crewAnimationSwitchState(page: Page): Promise<string | null> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Appearance", exact: true }).click();
  const control = settingRow(page, "crew-animation").getByRole("switch");
  await control.waitFor();
  const state = await control.getAttribute("aria-checked");
  await page.keyboard.press("Escape");
  return state;
}

/** The switch in Settings → Appearance, turned to the wanted state. */
async function turnCrewAnimation(page: Page, on: boolean): Promise<void> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Appearance", exact: true }).click();
  const switchControl = settingRow(page, "crew-animation").getByRole("switch");
  if ((await switchControl.getAttribute("aria-checked")) !== String(on))
    await switchControl.click();
  await expect(switchControl).toHaveAttribute("aria-checked", String(on));
  await page.keyboard.press("Escape");
}

test("the crew animation is drawn by default and the switch hides it", async () => {
  test.setTimeout(180_000);
  const app = await launchApp({ withMockProvider: true, scenarios: [lastTurnWords] });
  try {
    const { page } = app;
    await resizeWindow(app.app, page, WINDOW);

    // As shipped: the ring is drawn, and the switch reads on.
    await expect.poll(() => savedShowCrew(page)).not.toBe(false);
    expect(await crewAnimationSwitchState(page)).toBe("true");
    await expect.poll(async () => (await middleReading(page)).crewLayers).toBeGreaterThan(0);
    expect(await page.locator(FIRSTMATE).count()).toBe(1);

    // Off: no ring is drawn, and the middle keeps the first mate alone.
    await turnCrewAnimation(page, false);
    await expect.poll(() => savedShowCrew(page)).toBe(false);
    await expect.poll(async () => (await middleReading(page)).crewLayers).toBe(0);
    expect(await middleReading(page)).toEqual({ crewLayers: 0, crewScenes: 0, stageCanvases: 1 });

    // The switch is remembered: a fresh launch draws no ring either.
    await page.reload();
    await expect.poll(async () => (await middleReading(page)).crewLayers).toBe(0);
    // One canvas, and it drew something: the still first mate, never a blank stage.
    await expect.poll(() => firstmateDrawn(page)).toBe(true);

    // On again: the ring comes back on the same window.
    await turnCrewAnimation(page, true);
    await expect.poll(() => savedShowCrew(page)).not.toBe(false);
    expect(await crewAnimationSwitchState(page)).toBe("true");
    await expect.poll(async () => (await middleReading(page)).crewLayers).toBeGreaterThan(0);

    // With the ring on and a turn running, the first mate holds one still
    // frame and the mark never spins, while the ring's own crew move.
    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 60_000 });
    await input.fill(`Count the rivets, ${SALUTE_PROMPT_MARKER}, ${SLOW_CLOSE_PROMPT_MARKER}`);
    await input.press("Enter");
    // The still swaps to its working picture as the turn starts, so the mark
    // and that picture are both waited for before either is read: the spin
    // check over no mark at all would answer false on its first tick.
    await expect(page.locator("[data-last-turn-mark]")).toHaveCount(1, { timeout: 60_000 });
    // The turn is running: the mark carries the working signal the bubble reads
    // (tests/e2e/lastTurn.ts), never the character's pose name, which reads
    // idle before a turn has started as well as after it ended
    // (docs/testing.md, "The e2e assertion contract").
    await expect
      .poll(() => page.locator("[data-last-turn-mark]").getAttribute("data-working"), {
        timeout: 60_000,
      })
      .toBe("");
    await expect.poll(() => markSpins(page), { timeout: 60_000 }).toBe(false);
    const pictures = await picturesOnceSettled(page, 10);
    expect(new Set(pictures).size, "the first mate holds one frame").toBe(1);
    // Ten readings of a canvas that never painted are also one picture, so the
    // one frame is read as a painted frame too (docs/crew-orbits.md, "Showing
    // and hiding the crew").
    expect(await firstmateDrawn(page), "the held frame is painted").toBe(true);
  } finally {
    await app.close();
  }
});

/** Whether any animation on the working mark repeats without end: the spin. */
function markSpins(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [...document.querySelectorAll<SVGElement>("[data-last-turn-mark]")].some((mark) =>
      mark
        .getAnimations({ subtree: true })
        .some((animation) => animation.effect?.getTiming().iterations === Infinity),
    ),
  );
}

/**
 * The first mate's pictures once its frame has settled. The still writes its
 * working picture a beat after the turn starts and paints again when its state
 * changes, so a fixed wait would read a frame that is still to come and call
 * the change of picture motion: the ten readings begin only after two readings
 * 100 ms apart are equal.
 */
async function picturesOnceSettled(page: Page, count: number): Promise<string[]> {
  let previous = await firstmatePicture(page);
  for (let tries = 0; tries < 100; tries += 1) {
    await page.waitForTimeout(100);
    const picture = await firstmatePicture(page);
    if (picture === previous) return picturesDuring(page, count);
    previous = picture;
  }
  throw new Error("the first mate never settled on one picture");
}

/** The first mate's canvas as one picture: its own pixels, not the composite. */
function firstmatePicture(page: Page): Promise<string> {
  return page.locator(FIRSTMATE).evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
}

/** The first mate's picture, read `count` times 100 ms apart. */
async function picturesDuring(page: Page, count: number): Promise<string[]> {
  const pictures: string[] = [];
  for (let taken = 0; taken < count; taken += 1) {
    pictures.push(await firstmatePicture(page));
    await page.waitForTimeout(100);
  }
  return pictures;
}
