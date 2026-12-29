import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { launchApp } from "./launch";
import { settingRow } from "./settings";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * Hide task browsers (docs/task-browser.md, "Hidden task browsers"; the
 * keyboard rule, docs/keyboard.md "A new feature"): off on a new home, a
 * person turns it on in Settings › Integrations by keys alone, and it stays
 * on across a restart. How Chrome starts then is the engine's own probe
 * (chromeEngine.profiles.integration.test.ts), since journeys open the
 * built-in engine, which has no window either way.
 */
test("a person hides task browsers by keyboard, and the choice survives a restart", async () => {
  let launched = await launchApp();
  const { userDataDir, homeDir } = launched;
  const openRow = async () => {
    await pressWindowKey(launched.app, ",", ["meta"]);
    const tab = launched.page.locator('[role="tab"][id$="-tab-integrations"]');
    await focusOn(tab);
    await pressKey(tab, "Enter");
    return settingRow(launched.page, "hidden-browsers").getByRole("switch", {
      name: m.settingsTaskBrowsersHiddenTitle(),
    });
  };
  try {
    const toggle = await openRow();
    await expect(toggle).not.toBeChecked();
    await focusOn(toggle);
    await pressKey(toggle, "Space");
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await launched.close();
    launched = await launchApp({ userDataDir, homeDir });
    await expect(await openRow()).toBeChecked();
  } finally {
    await launched.close();
  }
});
