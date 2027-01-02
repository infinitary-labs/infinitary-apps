import { type Browser, chromium, expect, type Locator, type Page, test } from "@playwright/test";
import { chromiumLaunchOptions } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { changeReader, countOf, readByKeys, seedChange, TITLE } from "./changeReaderHome";
import { launchApp } from "./launch";
import { pairTab } from "./pairedBrowser";
import { showCard } from "./stack";
import { untilFocused } from "./windowKeys";

/**
 * Moves the focus by Tab alone until it rests on `target`: a paired browser takes back focus that
 * no key or press gave a frame (docs/browser-door.md, "Focus in a browser"). Two drawn frames after
 * each Tab let focus land in a frame of its own.
 */
async function tabTo(tab: Page, target: Locator): Promise<void> {
  const landed = () =>
    target.evaluate(
      (element) =>
        new Promise<boolean>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve(document.hasFocus() && element === document.activeElement),
            ),
          ),
        ),
    );
  for (let presses = 0; presses < 120; presses += 1) {
    if (await landed()) return;
    await tab.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the count");
}

/**
 * A merge card's change read in a paired browser (docs/browser-door.md), by keys alone: the page
 * holds the styles and code colors of the drawn lines to its own rules, and asks no other address.
 * The window's own journey is `change-reader.spec.ts`.
 */
test("a paired browser opens a merge card's change and reads its lines by keys alone", async () => {
  test.setTimeout(3 * 60_000);
  const userDataDir = scratchDir("infinitary-change-reader-browser-");
  seedChange(userDataDir);
  const port = await claimedPort();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_BROWSER_DOOR_PORT: String(port) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch(chromiumLaunchOptions({}));
    const tab = await browser.newPage();
    const refused: string[] = [];
    const asked: string[] = [];
    tab.on("console", (line) => {
      if (/Content Security Policy/i.test(line.text())) refused.push(line.text());
    });
    await pairTab(launched.app, launched.page, tab);
    await showCard(tab, TITLE);
    const count = countOf(tab);
    await expect(count).toBeVisible({ timeout: 30_000 });
    tab.on("request", (request) => asked.push(new URL(request.url()).host));
    refused.length = 0;

    await tabTo(tab, count);
    await readByKeys(tab);
    const shown = changeReader(tab);
    const colors = () =>
      shown
        .line("export function")
        .locator("span")
        .evaluateAll(
          (pieces) => new Set(pieces.map((piece) => getComputedStyle(piece).color)).size,
        );
    await expect.poll(colors).toBeGreaterThan(2);
    await tab.keyboard.press("Escape");
    await expect(shown.reader).toHaveCount(0);
    await untilFocused(count);

    expect(refused).toEqual([]);
    expect(asked.filter((host) => host && host !== new URL(tab.url()).host)).toEqual([]);
  } finally {
    await browser?.close();
    await launched.close();
  }
});
