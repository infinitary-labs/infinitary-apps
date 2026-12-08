import { expect, type Page, test } from "@playwright/test";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { promptInput } from "./prompt";
import { settingRow } from "./settings";

/**
 * The captain's answer on the ring: able to enable it via settings and disable
 * it as well (docs/crew-orbits.md, "Showing and hiding the crew"). One switch
 * in Settings → Appearance; the crew's ring is drawn by default, and switching
 * it off leaves the middle still with no ring at all.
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

/** The saved switch, as the window's own look holds it. */
function savedShowCrew(page: Page): Promise<boolean | undefined> {
  return page.evaluate(async () => (await window.infinitary.settings.getAppearance()).showCrew);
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
  const app = await launchApp({ withMockProvider: true });
  try {
    const { page } = app;
    await resizeWindow(app.app, page, WINDOW);

    // As shipped: the ring is drawn, and the switch reads on.
    await expect.poll(() => savedShowCrew(page)).toBe(true);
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

    // On again: the ring comes back on the same window.
    const input = promptInput(page);
    await input.fill("hello");
    await turnCrewAnimation(page, true);
    await expect.poll(() => savedShowCrew(page)).toBe(true);
    await expect.poll(async () => (await middleReading(page)).crewLayers).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
