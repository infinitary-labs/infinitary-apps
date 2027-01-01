import { expect, type Page, test } from "@playwright/test";
import { crewPlaneCounts, pointAtCrewmate } from "./crew";
import { crewRoster } from "./crewRoster";
import { type LaunchedApp, launchApp } from "./launch";
import { mockProviderOverrideModelsJson } from "./mockModels";
import { APP_CATALOG_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { hideRecord, recordCard } from "./rails";
import { HELD_TURN_PROMPT_MARKER, heldFirstmateTurn } from "./scenarios/heldFirstmateTurn";
import { settingRow } from "./settings";
import { runFromSearch } from "./windowKeys";

const figure = (page: Page) => page.getByRole("img", { name: /^First mate - / });
const crewOnStage = async (page: Page) =>
  (await crewPlaneCounts(page)).reduce((sum, count) => sum + count, 0);

// #1196: a switch that hides the first mate's figure on Home, keeping the crew
// ring, opening a task from it and the working mark.
test("hiding the first mate's figure keeps the crew and the working mark, and stays hidden after a restart", async () => {
  const fixture = await crewRoster(2);
  const launch = {
    ...fixture,
    withMockProvider: true,
    // The roster's account is OpenRouter, so its turns go to the stand-in.
    modelsJson: (port: number) => mockProviderOverrideModelsJson(port, "openrouter"),
    scenarios: [heldFirstmateTurn],
  };
  let app: LaunchedApp = await launchApp(launch);
  try {
    const { page } = app;
    await expect(figure(page)).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Appearance", exact: true }).click();
    const toggle = settingRow(page, "home-figure").getByRole("switch");
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("img", { name: /^First mate - /, includeHidden: true }),
    ).toHaveCount(0);
    await expect.poll(() => crewOnStage(page)).toBe(2);
    await page.screenshot({ path: test.info().outputPath("home-figure-hidden.png") });

    const input = promptInput(page);
    await input.fill(`how is everyone doing? ${HELD_TURN_PROMPT_MARKER}`);
    await input.press("Enter");
    await expect.poll(() => app.mockProvider?.heldThreadAnswers(), { timeout: 45_000 }).toBe(1);
    await expect(page.locator("[data-last-turn-mark][data-working]")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("home-figure-working.png") });
    app.mockProvider?.releaseThreadAnswer();
    await expect(page.locator("[data-last-turn-mark][data-working]")).toHaveCount(0, {
      timeout: 45_000,
    });

    const crewmate = await pointAtCrewmate(page);
    await page.mouse.click(crewmate.x, crewmate.y);
    await expect(recordCard(page)).toHaveAttribute("data-task-record", crewmate.id);
    await hideRecord(page).click();

    await app.close();
    app = await launchApp(launch);
    await expect.poll(() => crewOnStage(app.page)).toBe(2);
    await expect(figure(app.page)).toHaveCount(0);

    await runFromSearch(app.app, app.page, "home-figure.toggle");
    await expect(figure(app.page)).toBeVisible();

    const ask = async (on: boolean) => {
      const words = promptInput(app.page);
      await words.fill(
        APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action: "home-figure", value: { on } }),
      );
      await words.press("Enter");
    };
    await ask(false);
    await expect(figure(app.page)).toHaveCount(0);
    // The figure's label says when the first mate is idle, and it is hidden here.
    await expect(app.page.locator("[data-last-turn-mark][data-working]")).toHaveCount(0, {
      timeout: 45_000,
    });
    await ask(true);
    await expect(figure(app.page)).toBeVisible();
  } finally {
    await app.close();
  }
});
