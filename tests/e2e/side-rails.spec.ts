import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { widestRail } from "../../src/shared/preferences";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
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
import { focusOn, pressKey, untilFocused } from "./windowKeys";

/**
 * D5, the two side rails, against the built app (docs/ui-plugins.md). Since
 * phase 2 the left rail carries the Activity feed as a Tier-2 frame - and
 * since task-system P4 the right rail carries Tasks. Activity is present in
 * the default layout, while Tasks opens with its first board row. The tests
 * prove host-owned chrome and collapse,
 * dragging a rail's inner edge to set its width, and home-only rendering. That a rail holds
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

test("settings is home-only territory for the rails, and the dock survives the trip", async () => {
  const { page } = launched;
  const key = await commissionFirstTask(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("[data-screen-label]")).toHaveAttribute(
    "data-screen-label",
    "Settings",
  );
  expect(await page.locator("[data-rail]").count()).toBe(0);
  expect(await page.locator("[data-side-panel]").count()).toBe(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-screen-label]")).toHaveAttribute(
    "data-screen-label",
    "Null state",
  );
  expect(await page.locator("[data-rail]").count()).toBe(2);
  // Back home, the panels still have something to show: the rail is open
  // at once, with the feed's lines painted again in a fresh mount.
  await expect(startedLine(page, key)).toBeVisible({ timeout: 10_000 });
  await expect(nowFrame(page).locator("[data-now-group]").first()).toBeVisible({ timeout: 10_000 });
});

/** The message box's bordered shell, which the rails must clear. */
async function messageBox(page: Page) {
  return promptInput(page).evaluate((field) => {
    for (let box = field.parentElement; box; box = box.parentElement) {
      if (getComputedStyle(box).borderTopWidth !== "0px") {
        const { x, width } = box.getBoundingClientRect();
        return { left: x, right: x + width };
      }
    }
    throw new Error("the message box has no bordered shell");
  });
}

/** A rail's box, as the window draws it now. */
async function railBox(page: Page, side: "left" | "right") {
  const box = await page.locator(`[data-rail="${side}"]`).boundingBox();
  if (!box) throw new Error(`the ${side} rail has no box`);
  return box;
}

test("dragging a rail's inner edge sets its width, the arrows step it, and a relaunch keeps it", async () => {
  const { app, page } = launched;
  await commissionFirstTask(page);
  // Wide enough that the steps below stay under the widest a rail may be.
  await resizeWindow(app, page, { width: 1400, height: 860 });
  const edge = page.locator('[data-rail-resize="left"]');
  await expect(edge).toBeVisible();
  const first = await railBox(page, "left");
  const grip = await edge.boundingBox();
  if (!grip) throw new Error("the left rail's edge has no box");

  // Drag the inner edge 120 px toward the stage: the rail takes it, the
  // right rail stays the default width, and the stage gives it up.
  const rightBefore = await railBox(page, "right");
  const y = grip.y + grip.height / 2;
  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 60, y, { steps: 4 });
  await page.mouse.move(grip.x + grip.width / 2 + 120, y, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(Math.round(first.width + 120));
  expect((await railBox(page, "right")).width).toBe(rightBefore.width);
  await expect(edge).toHaveAttribute("aria-valuenow", String(Math.round(first.width + 120)));

  // Tab reaches the edge; Right twice widens the left rail by 32 px, Shift+Left
  // narrows it by 64.
  await pressKey(edge, "ArrowRight");
  await pressKey(edge, "ArrowRight");
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(Math.round(first.width + 152));
  await pressKey(edge, "Shift+ArrowLeft");
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(Math.round(first.width + 88));
  const saved = Math.round(first.width + 88);

  // The core holds it: a relaunch with the window's own storage wiped.
  const { userDataDir } = launched;
  await launched.close();
  for (const name of ["Local Storage", "IndexedDB", "Session Storage"]) {
    // e2e-fixture: mutation -- Prove the saved width comes from the app's settings, not the window's storage.
    rmSync(join(userDataDir, name), { recursive: true, force: true });
  }
  launched = await launchApp({ userDataDir, withMockProvider: true });
  const reopened = launched.page;
  await expect(reopened.locator('[data-rail="left"] [data-rail-resize]')).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(async () => Math.round((await railBox(reopened, "left")).width)).toBe(saved);

  // Enter gives the default width back.
  await pressKey(reopened.locator('[data-rail-resize="left"]'), "Enter");
  await expect
    .poll(async () => Math.round((await railBox(reopened, "left")).width))
    .toBe(Math.round(first.width));

  // The default width is saved too: a relaunch does not bring the old width back.
  await launched.close();
  launched = await launchApp({ userDataDir, withMockProvider: true });
  const again = launched.page;
  await expect(again.locator('[data-rail="left"] [data-rail-resize]')).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(async () => Math.round((await railBox(again, "left")).width))
    .toBe(Math.round(first.width));
});

test("a drag stops at the widest and the narrowest a rail may be, other keys do nothing, and a double click gives the default back", async () => {
  const { app, page } = launched;
  await commissionFirstTask(page);
  await resizeWindow(app, page, { width: 1400, height: 860 });
  const edge = page.locator('[data-rail-resize="left"]');
  await expect(edge).toBeVisible();
  const first = await railBox(page, "left");
  const widest = widestRail(await page.evaluate(() => window.innerWidth));
  // The narrowest the handle itself says a rail may be.
  const narrowest = Number(await edge.getAttribute("aria-valuemin"));
  const step = 16;
  const dragBy = async (dx: number) => {
    const grip = await edge.boundingBox();
    if (!grip) throw new Error("the left rail's edge has no box");
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y, { steps: 4 });
    await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
  };

  // Far past the widest the window allows: the rail stops at the cap.
  await dragBy(900);
  await expect.poll(async () => Math.round((await railBox(page, "left")).width)).toBe(widest);
  await expect(edge).toHaveAttribute("aria-valuenow", String(widest));

  // Far back past the narrowest: it stops at the handle's minimum.
  await dragBy(-1200);
  await expect.poll(async () => Math.round((await railBox(page, "left")).width)).toBe(narrowest);
  await expect(edge).toHaveAttribute("aria-valuenow", String(narrowest));

  // A key outside the handle's set leaves the width alone. Off the minimum
  // there is room both ways, and a later step shows it: it lands one step on
  // from the first step only if ArrowUp moved nothing between them.
  await pressKey(edge, "ArrowRight");
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(narrowest + step);
  await pressKey(edge, "ArrowUp");
  await pressKey(edge, "ArrowRight");
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(narrowest + 2 * step);

  // A double click on the edge gives the default width back.
  const grip = await edge.boundingBox();
  if (!grip) throw new Error("the left rail's edge has no box");
  await page.mouse.dblclick(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(Math.round(first.width));
});

test("a right-to-left window keeps each rail on its side and its handle on the stage side", async () => {
  const { page } = launched;
  await commissionFirstTask(page);
  await expect(page.locator('[data-rail-resize="right"]')).toBeVisible();
  // The language only sets the document's direction, so it is set here.
  await page.evaluate(() => document.documentElement.setAttribute("dir", "rtl"));
  const [left, right] = [await railBox(page, "left"), await railBox(page, "right")];
  expect(left.x).toBeLessThan(right.x);
  const leftEdge = page.locator('[data-rail-resize="left"]');
  const rightEdge = page.locator('[data-rail-resize="right"]');
  const [leftGrip, rightGrip] = [await leftEdge.boundingBox(), await rightEdge.boundingBox()];
  if (!leftGrip || !rightGrip) throw new Error("a rail's edge has no box");
  expect(leftGrip.x + leftGrip.width).toBeCloseTo(left.x + left.width, 0);
  expect(rightGrip.x).toBeCloseTo(right.x, 0);
  const y = leftGrip.y + leftGrip.height / 2;
  await page.mouse.move(leftGrip.x + leftGrip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(leftGrip.x + leftGrip.width / 2 + 60, y, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(Math.round(left.width + 60));
});

test("a saved width wider than the window allows is held to what leaves the message box its room, and returns when the window grows", async () => {
  const { app, page } = launched;
  await commissionFirstTask(page);
  await resizeWindow(app, page, { width: 1400, height: 860 });
  await pressKey(page.locator('[data-rail-resize="left"]'), "End");
  const innerWidth = () => page.evaluate(() => window.innerWidth);
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(widestRail(await innerWidth()));
  const wide = Math.round((await railBox(page, "left")).width);
  // The minimum window folds the rails shut (width 0), which would pass any cap;
  // this one is narrow enough to clamp the saved width and wide enough to keep them open.
  await resizeWindow(app, page, { width: 1100, height: 860 });
  const width = async () => Math.round((await railBox(page, "left")).width);
  await expect.poll(async () => widestRail(await innerWidth()) - (await width())).toBe(0);
  expect(await width()).toBeLessThan(wide);
  // The message box is centred in the window, so a rail wider than half the window's room
  // beyond the box would cover its edge.
  const left = await railBox(page, "left");
  const shellLeft = (await messageBox(page)).left;
  expect(shellLeft).toBeGreaterThanOrEqual(left.x + left.width);
  await resizeWindow(app, page, { width: 1400, height: 860 });
  await expect.poll(width).toBe(wide);
});

test("at Size 110% an undragged rail narrows to the cap, the rails stay open, and the message box clears both", async () => {
  const { app, page } = launched;
  await commissionFirstTask(page);
  await page.evaluate(async () => {
    const { appearance } = await window.infinitary.settings.getPreferences();
    await window.infinitary.settings.setAppearance({ ...appearance, size: 110 });
  });
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor(),
      ),
    )
    .toBeCloseTo(1.1, 2);
  // 990 is 900 CSS px at 110%, where the 300 px default no longer fits; 963 reads a fractional page.
  for (const outer of [990, 963]) {
    await resizeWindow(app, page, { width: outer, height: 860 });
    const inner = await page.evaluate(() => window.innerWidth);
    // widestRail floors the whole-number window; the page's own width has a fraction.
    const atCap = (width: number) => Math.floor(width + 0.001) === widestRail(inner);
    await expect.poll(async () => atCap((await railBox(page, "left")).width)).toBe(true);
    await expect.poll(async () => atCap((await railBox(page, "right")).width)).toBe(true);
    const [left, right] = [await railBox(page, "left"), await railBox(page, "right")];
    const shell = await messageBox(page);
    expect(shell.left).toBeGreaterThanOrEqual(left.x + left.width - 1);
    expect(shell.right).toBeLessThanOrEqual(right.x + 1);
  }
});

test("a finger drag on a rail's edge keeps going past the pan threshold", async () => {
  const { app, page } = launched;
  await commissionFirstTask(page);
  await resizeWindow(app, page, { width: 1400, height: 860 });
  const before = (await railBox(page, "left")).width;
  const grip = await page.locator('[data-rail-resize="left"]').boundingBox();
  if (!grip) throw new Error("the left rail's edge has no box");
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number | null) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: at === null ? [] : [{ x: at, y }],
    });
  await touch("touchStart", x);
  // 60 px is three times the 20 px after which a pan would take the finger.
  for (let step = 1; step <= 12; step++) await touch("touchMove", x + step * 5);
  await touch("touchEnd", null);
  await expect
    .poll(async () => Math.round((await railBox(page, "left")).width))
    .toBe(Math.round(before + 60));
});
