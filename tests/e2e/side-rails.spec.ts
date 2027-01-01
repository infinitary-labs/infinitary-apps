import { expect, type Page, test } from "@playwright/test";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow, settled } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import {
  dockFrameElement,
  dockRegion,
  dockSummaryLine,
  dockTitle,
  nowFrame,
  startedLine,
  taskKey,
} from "./rails";
import { focusOn, pressKey, runFromSearch, untilFocused } from "./windowKeys";

/**
 * D5, the two side rails, against the built app (docs/ui-plugins.md). Since
 * phase 2 the left rail carries the Activity feed as a Tier-2 frame - and
 * since task-system P4 the right rail carries Tasks. Activity is present in
 * the default layout, while Tasks opens with its first board row. The tests
 * prove host-owned chrome and collapse,
 * each rail's width by keys, and home-only rendering. That a rail holds
 * every panel placed on it is unit-tested
 * (src/renderer/src/personal/personalPlugins.test.ts).
 *
 * Each test starts from a fresh app and arranges the home it needs: the
 * docked cases commission their own task, so a failed case never leaves a
 * later one looking at an empty home (docs/testing.md).
 */

const TITLE = "refactor the auth middleware";

let launched: LaunchedApp;

test.beforeEach(async () => {
  launched = await launchApp({ withMockProvider: true });
  await expect(launched.page.locator("[data-screen-label]")).toHaveAttribute(
    "data-screen-label",
    "Null state",
  );
});

test.afterEach(async () => {
  await launched.close();
});

/**
 * The docked home: the spec's one task commissioned the way the captain
 * does, until its started line is in the feed and its row is in the now
 * panel. Returns the task's key.
 */
async function commissionFirstTask(page: Page): Promise<string> {
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${TITLE}`);
  await input.press("Enter");
  const key = await taskKey(page, TITLE);
  await expect(startedLine(page, key)).toBeVisible({ timeout: 20_000 });
  // The now panel has content - the crewmate stays in the working group
  // whether it is still working or has reported and gone idle.
  await expect(page.locator('[data-side-panel="now"] [data-side-panel-compact]')).toContainText(
    "working",
    { timeout: 20_000 },
  );
  await expect(nowFrame(page).locator("[data-now-group]").first()).toBeVisible({ timeout: 20_000 });
  return key;
}

test("collapse is host chrome: the header stays, the body goes out of sight, the rail stays open", async () => {
  const { page } = launched;
  const activity = page.locator('[data-side-panel="activity"]');
  const title = activity.locator("header");
  await expect(activity).toHaveAttribute("data-side-panel-collapsed", "");
  await expect(dockSummaryLine(page, "activity")).toHaveCount(0);
  await expect(title).toContainText(dockTitle("activity"));
  const key = await commissionFirstTask(page);
  await page.getByRole("button", { name: "Collapse Activity" }).click();
  // Its page runs on, out of sight, and says what it holds in the header:
  // the newest line in the title's place.
  await expect(activity.locator("[data-side-panel-body]")).toBeHidden();
  await expect(dockFrameElement(page, "activity")).toBeHidden();
  await expect(dockSummaryLine(page, "activity")).toBeVisible();
  await expect(title).not.toContainText(dockTitle("activity"));
  await expect(dockRegion(page, "activity")).toBeVisible();

  const words = dockSummaryLine(page, "activity").locator("[data-panel-summary-words]");
  const before = await words.innerText();
  const said = "check the release notes before the alpha";
  const input = promptInput(page);
  await input.fill(said);
  await input.press("Enter");
  await expect(words).not.toHaveText(before);
  // The collapse's own line may show first and the captain's wait its turn
  // behind it, so the captain's own line is the one this waits for.
  await expect(words).toContainText(said);
  await expect(dockSummaryLine(page, "activity")).toHaveAttribute("aria-description", /.+/);
  await expect(dockSummaryLine(page, "activity")).toHaveCount(1);
  await expect(activity.locator("[data-panel-summary-line-leaving]")).toHaveCount(0);

  // A newer line that replaces the focused line keeps focus on the line
  // (INF-1100): collapsing Tasks writes one, and its click moves no focus.
  await focusOn(dockSummaryLine(page, "activity"));
  await page.getByRole("button", { name: `Collapse ${dockTitle("now")}` }).dispatchEvent("click");
  await expect(words).not.toContainText(said);
  await untilFocused(dockSummaryLine(page, "activity"));

  await pressKey(dockSummaryLine(page, "activity"), "Enter");
  await expect(dockFrameElement(page, "activity")).toBeVisible();
  await expect(startedLine(page, key)).toBeVisible();
  await expect(title).toContainText(dockTitle("activity"));
});

// Issues #495 and #913 ask to resize a side rail and to have the size
// remembered. The drag itself is tests/browser/rail-width.test.tsx's.
test("a rail's width is set by keys, kept after a restart, and taken back by Reset to defaults", async () => {
  const size = { width: 1440, height: 900 };
  const width = (page: Page) =>
    page.locator('[data-rail="left"]').evaluate((rail) => rail.getBoundingClientRect().width);
  const drawn = (page: Page) => settled(page, () => width(page));
  const savedWidths = (page: Page) =>
    page.evaluate(async () => (await window.infinitary.settings.getLayout()).railWidths);
  const { userDataDir, homeDir } = launched;
  let usual: number;
  let kept: number;
  {
    const { app, page } = launched;
    await resizeWindow(app, page, size);
    const right = page.locator('[data-rail-edge="right"]');
    usual = await drawn(page);
    await runFromSearch(app, page, "rails.resize-left");
    const edge = page.locator('[data-rail-edge="left"]');
    await expect(edge).toBeFocused();
    await expect(right).not.toBeFocused();
    await pressKey(edge, "End");
    await expect.poll(() => width(page)).toBeGreaterThan(usual);
    const widest = await drawn(page);
    await pressKey(edge, "ArrowLeft");
    await expect.poll(() => width(page)).toBeLessThan(widest);
    const narrowed = await drawn(page);
    expect(narrowed).toBeGreaterThan(usual);
    await expect
      .poll(async () => (await savedWidths(page))?.left)
      .toBeCloseTo(narrowed / size.width, 4);
    expect(await savedWidths(page)).not.toHaveProperty("right");
    await pressKey(edge, "Enter");
    await expect.poll(() => width(page)).toBe(usual);
    await expect.poll(() => savedWidths(page)).toBeUndefined();
    await pressKey(edge, "ArrowRight");
    await expect.poll(() => width(page)).toBeGreaterThan(usual);
    kept = await drawn(page);
    await expect
      .poll(async () => (await savedWidths(page))?.left)
      .toBeCloseTo(kept / size.width, 4);
  }
  await launched.close();

  launched = await launchApp({ withMockProvider: true, userDataDir, homeDir });
  const { app, page } = launched;
  await resizeWindow(app, page, size);
  await expect.poll(() => width(page)).toBe(kept);

  await runFromSearch(app, page, "settings.panels");
  const reset = page.locator("[data-panels-reset]");
  await pressKey(reset, "Enter");
  await pressKey(reset, "Enter");
  await expect.poll(() => savedWidths(page)).toBeUndefined();
  await expect(reset).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect.poll(() => width(page)).toBe(usual);
});

test("settings folds the rails away out of reach, and the dock survives the trip", async () => {
  const { page } = launched;
  const key = await commissionFirstTask(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("[data-screen-label]")).toHaveAttribute(
    "data-screen-label",
    "Settings",
  );
  // Outside request #2080: Settings keeps both rails and their panels'
  // pages, folded away, hidden and inert, so nothing on them is in reach.
  await expect(page.locator("[data-rail][inert]")).toHaveCount(2);
  await expect(page.locator("[data-side-panel]:visible")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-screen-label]")).toHaveAttribute(
    "data-screen-label",
    "Null state",
  );
  expect(await page.locator("[data-rail]:not([inert])").count()).toBe(2);
  // Back home, the rail is open at once, with the feed's lines as they were.
  await expect(startedLine(page, key)).toBeVisible({ timeout: 10_000 });
  await expect(nowFrame(page).locator("[data-now-group]").first()).toBeVisible({ timeout: 10_000 });
});
