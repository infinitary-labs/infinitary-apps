import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { expectUpdateSeen, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

test("the approved inventory opens the exact live card without answering it", async () => {
  const userDataDir = scratchDir("infinitary-card-inventory-");
  const workspace = join(userDataDir, "fleet", "personal");
  mkdirSync(workspace, { recursive: true });
  cpSync(
    join(process.cwd(), "tests", "fixtures", "card-inventory"),
    join(workspace, "card-inventory"),
    { recursive: true },
  );
  const db = openDatabase(userDataDir);
  const store = new CardStore(db);
  const createdAt = Date.now() - 10_000;
  for (const card of [
    { id: "harbour-report", title: "Harbour report", createdAt },
    { id: "tide-report", title: "Tide report", createdAt: createdAt + 1, minimized: true as const },
  ]) {
    store.upsert({
      ...card,
      author: "firstmate",
      priority: 50,
      meta: "Reports",
      body: `<p>${card.title} is ready.</p>`,
      status: "ready",
      actions: [],
    });
  }
  db.close();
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
    await tide.click();
    await expect(tide).toHaveAttribute("data-result", "true");
    await expect(shownCard(page, "Tide report")).toBeVisible();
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
