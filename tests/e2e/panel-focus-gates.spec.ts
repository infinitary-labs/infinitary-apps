import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody, panelElement } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { shownPanelCard } from "./panelCards";
import { seedPersonalWorkspace } from "./personalFixtures";
import { focusOn } from "./windowKeys";

// A stale page focus record must not authorize another panel's action or front its card.
test("a panel cannot act as focused while Chromium focuses another panel", async () => {
  const userDataDir = scratchDir("infinitary-panel-focus-gates-");
  for (const panel of ["gate-a", "gate-b"]) {
    seedPersonalWorkspace(
      userDataDir,
      join(process.cwd(), "tests/fixtures/panel-focus-proof", panel),
      panel,
    );
  }
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1600, height: 900 });
    const a = panelBody(page, "gate-a");
    const b = panelBody(page, "gate-b");
    await expect(a.locator("[data-gate-a]")).toBeVisible();
    await expect(b.locator("[data-gate-b]")).toBeVisible();
    const frameA = await panelElement(page, "gate-a").getAttribute("name");
    const frameB = await panelElement(page, "gate-b").getAttribute("name");
    if (!frameA || !frameB) throw new Error("The panel frames are not named");
    // e2e-frame-actions: native -- The first frame's own press brings its card forward.
    await a.locator("[data-gate-a]").hover();
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }, name) => {
          const frame = BrowserWindow.getAllWindows()
            .flatMap((window) => window.webContents.mainFrame.framesInSubtree)
            .find((item) => item.name === name);
          if (!frame) throw new Error("Frame A is missing");
          return frame.executeJavaScript(
            "document.querySelector('[data-gate-a]').matches(':hover')",
            false,
          );
        }, frameA),
      )
      .toBe(true);
    // e2e-frame-actions: native -- The card needs a real press in the focused frame.
    await a.locator("[data-gate-a]").click();
    await expect(a.locator("[data-gate-presses]")).toHaveText("1");
    await expect(a.locator("[data-gate-card-answer]")).toHaveText("emitted");
    await expect(shownPanelCard(page, "gate-a", "base-card")).toBeVisible();
    await focusOn(panelElement(page, "gate-a"));
    // e2e-frame-actions: native -- The press gives frame B actual Chromium focus.
    await b.locator("[data-gate-b]").click();
    await expect(b.locator("[data-gate-b-answer]")).toHaveText("changed");
    await expect
      .poll(() => page.evaluate(() => window.infinitary.plugins.focusedFrame()))
      .toBe(frameB);
    expect(
      await panelElement(page, "gate-a").evaluate((element) => document.activeElement === element),
    ).toBe(true);
    await app.evaluate(async ({ BrowserWindow }, name) => {
      const frame = BrowserWindow.getAllWindows()
        .flatMap((w) => w.webContents.mainFrame.framesInSubtree)
        .find((item) => item.name === name);
      if (!frame) throw new Error("Frame A is missing");
      await frame.executeJavaScript(
        "window.postMessage('wrong-action', '*'); window.postMessage('wrong-card', '*')",
        false,
      );
    }, frameA);
    await expect(a.locator("[data-gate-answer]")).toHaveText("refused");
    expect((await page.evaluate(() => window.infinitary.settings.getAppearance())).theme).toBe(
      "light",
    );
    await expect(page.locator('[data-unread-dot="before"]')).toBeVisible();
    await expect(shownPanelCard(page, "gate-a", "base-card")).toBeVisible();
    await expect(shownPanelCard(page, "gate-a", "wrong-card")).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
