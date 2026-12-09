import { expect, type Page, test } from "@playwright/test";
import { type BuiltInThemeId, builtInTheme } from "../../src/shared/colorThemes";
import * as m from "../../src/shared/i18n/messages.generated";
import type { Theme } from "../../src/shared/preferences";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { REVISION_TITLE, seedRevisionCard } from "./revisions";
import { showCard } from "./stack";

async function openThemeSettings(page: Page) {
  await page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
  await page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
  return {
    system: page.getByRole("radio", { name: m.settingsAppearanceThemeSystem(), exact: true }),
    light: page.getByRole("combobox", {
      name: m.settingsAppearanceThemeLightPalette(),
      exact: true,
    }),
    dark: page.getByRole("combobox", { name: m.settingsAppearanceThemeDarkPalette(), exact: true }),
  };
}

async function expectPalette(page: Page, theme: Theme, palette: BuiltInThemeId) {
  await expect(page.locator("body")).toHaveAttribute("data-theme", theme);
  await expect(page.locator("body")).toHaveAttribute("data-color-theme", palette);
  const frameBody = cardBody(page, REVISION_TITLE).locator("body");
  await expect
    .poll(() =>
      frameBody.evaluate((body) => getComputedStyle(body).getPropertyValue("--accent").trim()),
    )
    .toBe(builtInTheme(palette).tokens["--accent"]);
}

test("the open card follows the display's appearance, retains its palettes on relaunch and keeps a fixed pick", async () => {
  const { userDataDir } = seedRevisionCard({ simple: true });
  let launched = await launchApp({ userDataDir, withMockProvider: true });
  const palette = { light: "one-light", dark: "dracula" } as const;
  try {
    const { page } = launched;
    await page.emulateMedia({ colorScheme: "dark" });
    const settings = await openThemeSettings(page);
    await settings.system.check();
    await settings.light.selectOption(palette.light);
    await settings.dark.selectOption(palette.dark);
    await expect
      .poll(() => page.evaluate(() => window.infinitary.settings.getAppearance()))
      .toMatchObject({ themeMode: "system", themePalettes: palette });
    await page.keyboard.press("Escape");
    await showCard(page, REVISION_TITLE);
    for (const theme of ["dark", "light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expectPalette(page, theme, palette[theme]);
      expect(await launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(
        "system",
      );
    }
    const { homeDir } = launched;
    await launched.close();
    launched = await launchApp({ userDataDir, homeDir, withMockProvider: true });
    const restarted = launched.page;
    await showCard(restarted, REVISION_TITLE);
    const native = await launched.app.evaluate(({ nativeTheme }) => ({
      source: nativeTheme.themeSource,
      theme: nativeTheme.shouldUseDarkColors ? ("dark" as const) : ("light" as const),
    }));
    expect(native.source).toBe("system");
    await expectPalette(restarted, native.theme, palette[native.theme]);
    const retained = await openThemeSettings(restarted);
    await expect(retained.system).toBeChecked();
    await expect(retained.light).toHaveValue(palette.light);
    await expect(retained.dark).toHaveValue(palette.dark);
    for (const fixed of ["light", "dark"] as const) {
      await restarted
        .getByRole("radio", {
          name:
            fixed === "dark" ? m.settingsAppearanceThemeDark() : m.settingsAppearanceThemeLight(),
          exact: true,
        })
        .check();
      const opposite = fixed === "dark" ? "light" : "dark";
      await restarted.emulateMedia({ colorScheme: opposite });
      await expect
        .poll(() => restarted.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches))
        .toBe(opposite === "dark");
      await expect(restarted.locator("body")).toHaveAttribute("data-theme", fixed);
      await expect
        .poll(() => launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource))
        .toBe(fixed);
    }
  } finally {
    await launched.close();
  }
});
