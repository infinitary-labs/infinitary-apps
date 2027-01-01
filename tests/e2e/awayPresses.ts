import { type ElectronApplication, expect, type Locator } from "@playwright/test";
import { pressWindowKey, type WindowKeyModifier } from "./windowKeys";

/** Counts the card choices an app's windows send on (`inf:cards:act`), the one way a press reaches the first mate. */
export async function countCardActs(app: ElectronApplication): Promise<() => Promise<number>> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
      }
    )._invokeHandlers;
    const act = handlers.get("inf:cards:act");
    if (!act) throw new Error("no handler for inf:cards:act");
    const counted = globalThis as { cardActs?: number };
    counted.cardActs = 0;
    ipcMain.removeHandler("inf:cards:act");
    ipcMain.handle("inf:cards:act", (event, ...args) => {
      counted.cardActs = (counted.cardActs ?? 0) + 1;
      return act(event, ...args);
    });
  });
  return () => app.evaluate(() => (globalThis as { cardActs?: number }).cardActs ?? 0);
}

/**
 * Presses a choice marked as made elsewhere by pointer and by the shortcut it shows. Each press the card
 * takes pulses its tag by drawing it anew, so the mark left on the old one goes.
 */
export async function pressAwayEveryWay(
  app: ElectronApplication,
  tag: Locator,
  button: Locator,
): Promise<void> {
  const shortcut = await button.getAttribute("aria-keyshortcuts");
  if (!shortcut) throw new Error("the choice shows no shortcut");
  const modifiers = shortcut.split("+");
  const key = modifiers.pop() as string;
  // `force`: Playwright waits out `aria-disabled`, and a person's click does not.
  for (const press of [
    () => button.click({ force: true }),
    () =>
      // The window's keys are read in the main process, which a page's own key never reaches.
      pressWindowKey(
        app,
        key,
        modifiers.map((each) => each.toLowerCase() as WindowKeyModifier),
      ),
  ]) {
    await tag.evaluate((element) => element.setAttribute("data-before-press", ""));
    await press();
    await expect(tag).not.toHaveAttribute("data-before-press");
  }
}
