import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "../../src/shared/smallestWindow";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE } from "./mockProvider";
import { readSavedData } from "./savedData";
import { assertSettingsFits, settingRow } from "./settings";
import { pushCards, shownCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

/**
 * Sound for new cards (issue #396: "a short sound on every new card", off
 * until turned on; the captain's picks: Glass fifth by default and the other
 * chimes in a list). In the real app, by keys, the switch turns on and a
 * chime is picked (from the list itself on the Mac), which plays once; an
 * answer card the first mate raises plays it, and so does a card listed
 * while the app has hidden the window
 * (the Settings line promises the chime while minimized or behind other
 * windows); both choices are saved and still there after the app
 * reopens, and the rows fit the smallest window.
 * Fixture: isolated HOME and userData, the mock provider answering as the
 * first mate. The window counts each chime it played on the document
 * (docs/new-card-sound.md, "Seeing it in a test").
 */

const sounds = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset.newCardSounds ?? "0"));
const lastChime = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.newCardChime);
const previews = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.newCardPreviews);

function savedChime(userDataDir: string) {
  return readSavedData(userDataDir, (db) => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'new-card-sound'").get() as
      | { value: string }
      | undefined;
    return row ? JSON.parse(row.value) : null;
  });
}

const settings = (page: Page) =>
  page.getByRole("button", { name: m.shellTopBarSettings(), exact: true });
const appearance = (page: Page) =>
  page.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true });
const soundSwitch = (page: Page) => settingRow(page, "new-card-sound").getByRole("switch");
const chimeList = (page: Page) => settingRow(page, "new-card-chime").getByRole("combobox");

test("turns the new-card chime on by keys, plays the picked chime for a new card, and keeps both", async () => {
  let launched = await launchApp({ withMockProvider: true });
  const { userDataDir, homeDir } = launched;
  try {
    const { app, page } = launched;
    await settings(page).click();
    await appearance(page).click();
    await expect(soundSwitch(page)).toHaveAttribute("aria-checked", "false");
    await expect(chimeList(page)).toHaveValue("glass");
    await focusOn(settingRow(page, "ambient-volume").getByRole("slider"), { focusVisible: true });
    await pressKey(settingRow(page, "ambient-volume").getByRole("slider"), "Tab");
    await expect(soundSwitch(page)).toBeFocused();
    await pressKey(soundSwitch(page), "Space");
    await expect(soundSwitch(page)).toHaveAttribute("aria-checked", "true");
    await pressKey(soundSwitch(page), "Tab");
    await expect(chimeList(page)).toBeFocused();
    // A closed list's arrow keys change its value on Linux and Windows; on
    // the Mac they open the system menu, which the test cannot drive.
    if (process.platform === "linux" || process.platform === "win32") {
      await pressKey(chimeList(page), "ArrowDown");
    } else {
      await chimeList(page).selectOption("bell");
    }
    await expect(chimeList(page)).toHaveValue("bell");
    await expect.poll(() => previews(page)).toBe("1");
    await expect.poll(() => lastChime(page)).toBe("bell");
    await expect.poll(() => savedChime(userDataDir)).toEqual({ on: true, chime: "bell" });

    // The rows fit the smallest window.
    const was = await resizeWindow(app, page, SMALLEST_WINDOW);
    await soundSwitch(page).scrollIntoViewIfNeeded();
    await assertSettingsFits(page);
    await resizeWindow(app, page, was);
    await pressKey(appearance(page), "Escape");

    // A card the first mate raises plays the picked chime once.
    const before = await sounds(page);
    await askFirstmate(page, `hello ${ANSWER_PROMPT_MARKER}`);
    await expect(shownCard(page, MOCK_ANSWER_TITLE)).toBeVisible();
    await expect.poll(() => sounds(page)).toBe(before + 1);
    expect(await lastChime(page)).toBe("bell");

    // The app hides its window, and a card listed to it then still plays the
    // chime: nothing in the window waits for it to be shown. Under this
    // launcher the page still reads itself visible on Linux, Windows and the
    // Mac alike, so this step does not show the chime with a page that reads
    // hidden.
    // A card listed within the last chime's second of quiet plays nothing,
    // so each try lists one more new card until one lands after the quiet.
    const heard = await sounds(page);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()),
    ).toBe(false);
    const listed = await page.evaluate(() => window.infinitary.cards.list());
    const answer = listed.find((card) => card.title === MOCK_ANSWER_TITLE);
    if (!answer) throw new Error("the first mate's answer card is not listed");
    let tries = 0;
    await expect
      .poll(
        async () => {
          tries += 1;
          const arrived = Array.from({ length: tries }, (_, n) => ({
            ...answer,
            id: `${answer.id}-while-hidden-${n}`,
            lifecycleId: `while-hidden-${n}`,
          }));
          await pushCards(app, [...listed, ...arrived]);
          return sounds(page);
        },
        { intervals: [500] },
      )
      .toBe(heard + 1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());
    await launched.close();

    launched = await launchApp({ withMockProvider: true, userDataDir, homeDir });
    const reopened = launched.page;
    await settings(reopened).click();
    await appearance(reopened).click();
    await expect(soundSwitch(reopened)).toHaveAttribute("aria-checked", "true");
    await expect(chimeList(reopened)).toHaveValue("bell");
    // The cards the window opens with are not new.
    expect(await sounds(reopened)).toBe(0);
  } finally {
    await launched.close();
  }
});
