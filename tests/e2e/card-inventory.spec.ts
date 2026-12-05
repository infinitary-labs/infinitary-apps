import { expect, test } from "@playwright/test";
import { seedCardInventory } from "./cardInventory";
import { panelBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { expectUpdateSeen, shownCard, stageAtRest } from "./stack";
import { pressKey } from "./windowKeys";

test("the approved inventory opens the exact live card without answering it", async () => {
  const userDataDir = seedCardInventory();
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1600, height: 900 });
    const panel = panelBody(page, "card-inventory");
    const tide = panel.locator('[data-card-id="tide-report"]');
    await expect(tide).toBeVisible();
    await expect(panel.locator('[data-card-id="harbour-report"]')).toBeVisible();
    await expect(shownCard(page, "Harbour report")).toBeVisible();
    await tide.evaluate((button) => (button as HTMLButtonElement).click());
    await expect(tide).toHaveAttribute("data-result", "false");
    await expect(shownCard(page, "Harbour report")).toBeVisible();
    // e2e-frame-actions: native -- This journey verifies the trusted pointer gesture boundary.
    await tide.click();
    await expect(tide).toHaveAttribute("data-result", "true");
    await expect(shownCard(page, "Tide report")).toBeVisible();
    // A panel-frame click is not a window touch; watched presence needs one to record a sighting.
    await stageAtRest(page);
    await shownCard(page, "Tide report").locator("[data-card-title]").click();
    await expectUpdateSeen(page, "tide-report");
    await expect(tide).toHaveAttribute("data-viewed", "true");
    expect(
      await page.evaluate(async () =>
        (await window.infinitary.cards.list()).map((card) => card.id),
      ),
    ).toContain("tide-report");
    const harbour = panel.locator('[data-card-id="harbour-report"]');
    await pressKey(harbour, "Enter");
    await expect(shownCard(page, "Harbour report")).toBeVisible();
  } finally {
    await launched.close();
  }
});
