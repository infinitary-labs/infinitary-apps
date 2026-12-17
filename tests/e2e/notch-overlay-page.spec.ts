import { expect, test } from "@playwright/test";
import {
  DETAIL_HEIGHT,
  MONITOR_HEIGHT,
  MONITOR_WIDTH,
  NOTCH_WIDTH,
  WING_WIDTH,
} from "../../src/main/notchOverlayGeometry";
import { type NotchReadout, notchOverlayPage } from "../../src/main/notchOverlayPage";
import { notchReadout } from "../../src/main/notchReadout";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";

// The approved notch preview: two counts, one line on either wing, and no empty wing.
for (const layout of ["notch", "monitor"] as const) {
  test(`the ${layout} separates decisions, notes and Attention and reveals one detail on hover`, async () => {
    const { app, close } = await launchApp({
      userDataDir: scratchDir("infinitary-notch-page-"),
      withMockProvider: true,
    });
    try {
      const width = layout === "monitor" ? MONITOR_WIDTH : NOTCH_WIDTH + 2 * WING_WIDTH;
      const height = (layout === "monitor" ? MONITOR_HEIGHT : 38) + DETAIL_HEIGHT;
      const opened = app.waitForEvent("window");
      await app.evaluate(
        async ({ BrowserWindow }, options) => {
          const win = new BrowserWindow({
            show: false,
            frame: false,
            transparent: true,
            width: options.width,
            height: options.height,
          });
          await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(options.html)}`);
        },
        { html: notchOverlayPage(layout), width, height },
      );
      const page = await opened;
      const now = Date.now();
      const update = async (decisions: number, notes: number, attention = 0) => {
        const data = notchReadout(
          {
            decisions,
            notes,
            attention,
            ...(decisions ? { oldestDecision: now - 18 * 60_000 } : {}),
            ...(notes ? { oldestNote: now - 6 * 60_000 } : {}),
          },
          now,
        );
        await page.evaluate((state: NotchReadout) => {
          if (!("setCounts" in window) || typeof window.setCounts !== "function")
            throw new Error("The notch page has no count receiver");
          return window.setCounts(state);
        }, data);
      };
      const left = page.locator("#d");
      const right = page.locator("#n");
      const detail = page.locator("#detail");
      const dot = page.locator("#dot");
      await update(3, 2);
      await expect(left).toHaveText("3");
      await expect(right).toHaveText("2");
      await expect(left).toHaveCSS("opacity", "1");
      await expect(right).toHaveCSS("opacity", "1");
      await expect(detail).toHaveCSS("opacity", "0");
      const gap = async () => {
        const [decision, note] = await Promise.all([left.boundingBox(), right.boundingBox()]);
        if (!decision || !note) throw new Error("Both counts must be visible to measure the gap");
        return Math.round(note.x - decision.x - decision.width);
      };
      await expect.poll(gap).toBe(layout === "monitor" ? 0 : NOTCH_WIDTH);
      await page.keyboard.press("Tab");
      await expect(left).toBeFocused();
      await expect(detail).toHaveCSS("opacity", "1");
      await page.keyboard.press("Enter");
      await expect(page).toHaveTitle(/^open:/);
      await page.keyboard.press("Tab");
      await expect(right).toBeFocused();
      await page.keyboard.press("Tab");
      await left.hover();
      await expect(detail).toHaveCSS("opacity", "1");
      await expect(detail.locator("#label")).toHaveText(m.trayOldestDecision());
      await expect(detail.locator("#value")).toHaveText(m.recordAgeShortMinutes({ minutes: "18" }));
      await test.info().attach(layout, { body: await page.screenshot(), contentType: "image/png" });
      await page.mouse.move(width / 2, layout === "monitor" ? height - 2 : 15);
      await expect(detail).toHaveCSS("opacity", "0");
      await update(3, 2, 1);
      await expect(dot).toBeVisible();
      await expect(left).toHaveText("3");
      await right.hover();
      await expect(detail).toHaveCSS("opacity", "1");
      await expect(detail.locator("#label")).toHaveText(m.uiCardKindAttention());
      await expect(detail.locator("#value")).toHaveText("1");
      await right.click();
      await expect(page).toHaveTitle(/^open:/);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await update(0, 2);
      await expect(left).toHaveCSS("opacity", "0");
      await expect(left).toBeDisabled();
      await expect(right).toHaveText("2");
      if (layout === "monitor") {
        expect(
          await right.evaluate((button) => {
            const row = button.getBoundingClientRect();
            return row.x + row.width / 2;
          }),
        ).toBe(width / 2);
      }
      await expect(detail.locator("#label")).toHaveText(m.trayOldestNote());
      await expect(detail.locator("#value")).toHaveText(m.recordAgeShortMinutes({ minutes: "6" }));
      await update(0, 0, 1);
      await expect(right).toHaveCSS("opacity", "0");
      await expect(left).toHaveCSS("opacity", "1");
      await expect(dot).toBeVisible();
      await expect(left).toHaveText("");
      await update(4, 2);
      await update(3, 2);
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      await update(0, 0);
      await expect(left).toHaveCSS("opacity", "0");
      await expect(right).toHaveCSS("opacity", "0");
      await expect(detail).toHaveCSS("opacity", "0");
    } finally {
      await close();
    }
  });
}
