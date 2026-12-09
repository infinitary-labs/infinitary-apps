import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID } from "./mockModels";
import { promptInput } from "./prompt";
import { expandDock, nowFrame } from "./rails";
import {
  lastTurnWords,
  SALUTE_PROMPT_MARKER,
  SLOW_CLOSE_PROMPT_MARKER,
} from "./scenarios/lastTurnWords";
import { settingRow } from "./settings";

/**
 * Throwaway: the live proof of the crew animation switch at the still middle,
 * one clean transcript for plan revision 3. The switch's on state now draws
 * the ring around the still first mate, and the mark beside Working never
 * turns, so the scenarios read the still picture and the mark's animations
 * beside the ring's own crew.
 */

const EVIDENCE =
  "/Users/philipp/Library/Application Support/infinitary/crewmates/7a2c864b/evidence";
const SLOW_TURN = `Count them again, ${SALUTE_PROMPT_MARKER}, ${SLOW_CLOSE_PROMPT_MARKER}`;

function fixture(): string {
  const userDataDir = scratchDir("infinitary-crew-proof-still-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  for (const [id, title, status] of [
    ["rivets", "Count the rivets on the wing", "working"],
    ["harbour", "Print the harbour map", "idle"],
  ] as const) {
    const worktreeDir = join(userDataDir, "worktrees", id);
    mkdirSync(worktreeDir, { recursive: true });
    seedTask(tasks, {
      id,
      title,
      status,
      worktreeDir,
      model: { provider: MOCK_PROVIDER_ID, id: MOCK_MODEL_ID },
    });
  }
  db.close();
  return userDataDir;
}

function stageReading(page: Page) {
  return page.evaluate(async () => {
    const stage = document.querySelector<HTMLCanvasElement>("[data-character-frame] canvas");
    let stagePainted = false;
    if (stage) {
      const blank = document.createElement("canvas");
      blank.width = stage.width;
      blank.height = stage.height;
      stagePainted = stage.toDataURL("image/png") !== blank.toDataURL("image/png");
    }
    return {
      savedShowCrew: (await window.infinitary.settings.getAppearance()).showCrew,
      crewLayers: document.querySelectorAll("canvas[data-crew-layer]").length,
      crewScenes: document.querySelectorAll("[data-crew-scene]").length,
      crewmates: document.querySelectorAll("[data-crew-model-name]").length,
      stageCanvases: document.querySelectorAll("[data-character-frame] canvas").length,
      stagePainted,
      markSpins: [...document.querySelectorAll<SVGElement>("[data-last-turn-mark]")].some((mark) =>
        mark
          .getAnimations({ subtree: true })
          .some((animation) => animation.effect?.getTiming().iterations === Infinity),
      ),
      markEmber: (() => {
        const mark = document.querySelector<SVGElement>("[data-last-turn-mark]");
        return mark ? getComputedStyle(mark).color : null;
      })(),
    };
  });
}

async function turnCrewAnimation(page: Page, on: boolean) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Appearance", exact: true }).click();
  const control = settingRow(page, "crew-animation").getByRole("switch");
  await control.waitFor();
  if ((await control.getAttribute("aria-checked")) !== String(on)) await control.click();
  await expect(control).toHaveAttribute("aria-checked", String(on));
  await page.keyboard.press("Escape");
}

const FIRSTMATE = 'canvas[aria-label^="First mate"]';

async function picturesDuring(page: Page, count: number): Promise<string[]> {
  const pictures: string[] = [];
  for (let taken = 0; taken < count; taken += 1) {
    pictures.push(
      await page.locator(FIRSTMATE).evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL()),
    );
    await page.waitForTimeout(100);
  }
  return pictures;
}

test("the switch draws the ring around a still first mate, hides it, keeps the choice and brings it back", async () => {
  test.setTimeout(900_000);
  const log: string[] = [];
  const home = fixture();
  const launch = () =>
    launchApp({ userDataDir: home, withMockProvider: true, scenarios: [lastTurnWords] });
  let app = await launch();
  try {
    let { page } = app;
    await resizeWindow(app.app, page, { width: 1280, height: 900 });
    await promptInput(page).waitFor();

    // On at first launch, with the crew drawn around the first mate.
    await expect
      .poll(async () => (await stageReading(page)).crewmates, { timeout: 120_000 })
      .toBeGreaterThan(0);
    const on = await stageReading(page);
    log.push(
      `switch-on-at-launch: saved look carries no off state (${on.savedShowCrew !== false}), the middle mounts ${on.crewLayers} ring layers and ${on.crewScenes} crew scenes with ${on.crewmates} crewmates placed, and draws ${on.stageCanvases} stage canvases, painted (${on.stagePainted})`,
    );
    await page.screenshot({ path: join(EVIDENCE, "still-switch-on.png") });

    // On, with a turn running: the mark never turns and the picture holds.
    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 60_000 });
    await input.fill(SLOW_TURN);
    await input.press("Enter");
    await expect
      .poll(async () => (await stageReading(page)).markSpins, { timeout: 60_000 })
      .toBe(false);
    await expect
      .poll(() => page.locator(FIRSTMATE).getAttribute("aria-label"), { timeout: 60_000 })
      .toBe("First mate - working");
    await page.waitForTimeout(600);
    const working = await stageReading(page);
    const pictures = await picturesDuring(page, 10);
    log.push(
      `switch-on-keeps-the-middle-still: with the turn running the mark is ${working.markEmber}, turns without end (${working.markSpins}), and the first mate's picture across ten readings is ${new Set(pictures).size} picture(s); the ring still draws ${working.crewLayers} layers and ${working.crewmates} crewmates`,
    );
    await page.screenshot({ path: join(EVIDENCE, "still-switch-on-working.png") });
    expect(new Set(pictures).size).toBe(1);
    expect(working.markSpins).toBe(false);

    // Off: no ring at all, one painted still first mate, and the mark still still.
    await turnCrewAnimation(page, false);
    await expect
      .poll(async () => (await stageReading(page)).crewLayers, { timeout: 60_000 })
      .toBe(0);
    const off = await stageReading(page);
    log.push(
      `switch-off-hides-the-ring: ${off.crewLayers} ring layers, ${off.crewScenes} crew scenes, ${off.crewmates} crewmates placed, ${off.stageCanvases} stage canvases painted (${off.stagePainted}), saved off state (${off.savedShowCrew === false}), the mark's ember ${off.markEmber} turning (${off.markSpins})`,
    );
    await page.screenshot({ path: join(EVIDENCE, "still-switch-off.png") });
    expect(off.crewLayers).toBe(0);
    expect(off.stagePainted).toBe(true);

    // The choice survives a relaunch, and turning it on again brings the ring back.
    await app.close();
    app = await launch();
    ({ page } = app);
    await resizeWindow(app.app, page, { width: 1280, height: 900 });
    await promptInput(page).waitFor();
    await expect
      .poll(async () => (await stageReading(page)).stageCanvases, { timeout: 120_000 })
      .toBeGreaterThan(0);
    const relaunched = await stageReading(page);
    log.push(
      `choice-survives-relaunch: the second launch reads the off state (${relaunched.savedShowCrew === false}), draws ${relaunched.crewLayers} ring layers and paints its one still first mate (${relaunched.stagePainted})`,
    );
    await page.screenshot({ path: join(EVIDENCE, "still-switch-off-relaunch.png") });
    expect(relaunched.savedShowCrew).toBe(false);

    await turnCrewAnimation(page, true);
    await expect
      .poll(async () => (await stageReading(page)).crewmates, { timeout: 60_000 })
      .toBeGreaterThan(0);
    const back = await stageReading(page);
    log.push(
      `choice-survives-relaunch, turned on again: ${back.crewLayers} ring layers, ${back.crewScenes} crew scenes, ${back.crewmates} crewmates placed, stage painted (${back.stagePainted}), saved off state gone (${back.savedShowCrew !== false})`,
    );
    await page.screenshot({ path: join(EVIDENCE, "still-switch-on-again.png") });
  } finally {
    writeFileSync(join(EVIDENCE, "proof-still-switch.txt"), `${log.join("\n")}\n`);
    await app.close();
  }
});

test("a working task stays in the Tasks panel while the ring is off", async () => {
  test.setTimeout(600_000);
  const log: string[] = [];
  const app = await launchApp({ userDataDir: fixture(), withMockProvider: true });
  try {
    const { page } = app;
    await resizeWindow(app.app, page, { width: 1280, height: 900 });
    await promptInput(page).waitFor();
    await turnCrewAnimation(page, false);
    await expect
      .poll(async () => (await stageReading(page)).crewLayers, { timeout: 60_000 })
      .toBe(0);
    await expandDock(page, "now");
    const working = nowFrame(page).locator('[data-now-group="working"] [data-now-key]').first();
    await expect(working).toBeVisible({ timeout: 120_000 });
    const key = await working.getAttribute("data-now-key");
    const words = (await working.innerText()).replace(/\s+/g, " ").trim();
    const panel = (await nowFrame(page).locator("body").innerText()).replace(/\s+/g, " ").trim();
    log.push(
      `counts-live-elsewhere: with the ring off the Tasks panel's working group lists ${key} ("${words}"); the panel reads "${panel}"`,
    );
    await page.screenshot({ path: join(EVIDENCE, "still-switch-off-panel.png") });
  } finally {
    writeFileSync(join(EVIDENCE, "proof-still-panel.txt"), `${log.join("\n")}\n`);
    await app.close();
  }
});
