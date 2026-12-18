import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { MAC_ONLY_TAG } from "./tags";
import { pressKey, untilWindowCommands } from "./windowKeys";

// The Mac waiting indicator follows the restored stack, and a click on its nonfocusable panel opens the app.
test("the waiting indicator opens Infinitary and gets out of its way", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", "Only macOS has the waiting indicator panel");
  const userDataDir = scratchDir("infinitary-waiting-cards-");
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    for (const [id, title] of [
      ["publish", "Publish the release notes?"],
      ["docs", "The guide is ready"],
      ["tests", "The checks passed"],
    ] as const) {
      cards.upsert({
        id,
        title,
        body: `<p>${title}</p>`,
        meta: "first mate",
        author: "firstmate",
        priority: 30,
        status: "ready",
        createdAt: Date.now(),
        actions:
          id === "publish"
            ? [
                { id: "publish", label: "Publish", default: true },
                { id: "hold", label: "Not now" },
              ]
            : [],
      });
    }
  } finally {
    db.close();
  }
  const { app, close } = await launchApp({
    userDataDir,
    withMockProvider: true,
    shell: false,
    env: { INFINITARY_NOTCH_OVERLAY: "1" },
  });
  try {
    const desktop = () => app.windows().find((page) => page.url().startsWith("file:"));
    await expect.poll(() => desktop()?.url()).toBeTruthy();
    const page = desktop();
    if (!page) throw new Error("The desktop closed before Settings opened");
    await untilWindowCommands(page);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Appearance", exact: true }).click();
    const toggle = page.getByRole("switch", { name: "Notch", exact: true });
    const width = page.getByRole("slider", { name: "Notch width", exact: true });
    await expect(toggle).not.toBeChecked();
    await pressKey(toggle, "Space");
    await expect(width).toHaveValue("100");
    await pressKey(width, "ArrowRight");
    await expect(width).toHaveValue("105");
    const chosenPercent = Number(await width.inputValue());
    const saved = () =>
      page.evaluate(
        async () => (await window.infinitary.settings.getAppearance()).waitingIndicator,
      );
    await expect.poll(async () => (await saved())?.enabled).toBe(true);
    await expect.poll(async () => (await saved())?.width).toBe(chosenPercent);
    const panel = () => app.windows().find((w) => w.url().startsWith("data:text/html"));
    await expect.poll(() => panel()?.url()).toBeTruthy();
    const counts = panel();
    if (!counts) throw new Error("The waiting indicator closed before it showed the counts");
    const visible = async () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (w) => w.webContents.getURL().startsWith("data:text/html") && w.isVisible(),
        ),
      );
    await expect.poll(visible).toBe(true);
    await expect(counts.getByRole("button", { name: "1", exact: true })).toBeVisible();
    const notes = counts.getByRole("button", { name: "2", exact: true });
    await expect(notes).toBeVisible();
    await notes.click();
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL()),
      )
      .toBe(page.url());
    await expect.poll(visible).toBe(false);
    await pressKey(toggle, "Space");
    await expect.poll(async () => (await saved())?.enabled).toBe(false);
    expect((await saved())?.width).toBe(chosenPercent);
    await expect.poll(() => panel()?.url()).toBeUndefined();

    // Choosing a width must show the real panel without switching away from Settings, even on an empty stack.
    await page.evaluate(async () => {
      for (const id of ["publish", "docs", "tests"])
        await window.infinitary.cards.minimize(id, true);
    });
    await pressKey(toggle, "Space");
    await expect.poll(visible).toBe(true);
    const preview = panel();
    if (!preview) throw new Error("No preview while Settings has focus");
    await expect(preview.getByRole("button", { name: "0", exact: true })).toHaveCount(2);
    await expect.poll(visible, { timeout: 6000 }).toBe(false);
    await pressKey(width, "ArrowRight");
    await expect.poll(visible).toBe(true);
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL()),
      )
      .toBe(page.url());
    await pressKey(toggle, "Space");
    await expect.poll(() => panel()?.url()).toBeUndefined();
  } finally {
    await close();
  }
});
