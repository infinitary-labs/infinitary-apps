import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CARD_OVERLAY_ATTRIBUTE } from "../../src/shared/cardOverlay";
import * as m from "../../src/shared/i18n/messages.generated";
import type { Scenario } from "../e2e/mockProvider";
import { promptInput } from "../e2e/prompt";
import { scratchDir } from "../helpers/scratchDirs";
import { type InstalledApp, launchInstalled } from "../installed/installedApp";
import { OVERLAY_CARD_PROMPT, OVERLAY_CARD_TITLE, overlayCards } from "./overlayCards";
import {
  clickAt,
  EX_STYLE,
  frontWindow,
  monitorAt,
  notificationState,
  pressKeys,
  type StandInGame,
  shownWindows,
  startStandInGame,
  VK,
  windowAt,
} from "./overlayDesktop";
import { screenshot } from "./windowsMachine";

/**
 * The glance on Windows 11 (docs/glance.md; the maintainer's plan for the Notch,
 * points 1, 2, 7 and 9): the installed app, its switch turned on in Settings,
 * General, as a person turns it on, and a waiting decision from the stand-in
 * first mate. With the app's own window put away, what Windows says of the
 * glance's window - a tool window with no taskbar button, topmost, a 288 point
 * strip 6 pixels below the top centre - is read through user32.
 */

const evidence = process.env.INFINITARY_INSTALLED_EVIDENCE;
const GLANCE_WIDTH = 288;
const GAP = 6;
const BAR_WIDTH = 120;
const BAR_HEIGHT = 28;
/**
 * The glance's own display's scale: Windows reports a window's rectangle in pixels, the page draws in
 * points, and the glance is placed from the display it is on, not from the app's main window.
 */
let scale = 1;
const px = (points: number) => Math.round(points * scale);

/** A note that asks for no choice, put up beside the decision: the overlay's own default is the decision, not this card. */
const NOTE_PROMPT = "put up the harbour log note";
const NOTE_ID = "harbour-log";
const NOTE_TITLE = "Harbour log filed";

/** The decision of the overlay's check, and a note with no choice, so a row's own card is never the overlay's default. */
const glanceCards: Scenario = () => {
  const base = overlayCards();
  return (request) => {
    const { isFirstmate, wantsStream, latestUserTail, hasToolResults } = request;
    if (isFirstmate && wantsStream && !hasToolResults && latestUserTail.includes(NOTE_PROMPT))
      return {
        calls: [
          {
            name: "emit_card",
            args: { id: NOTE_ID, title: NOTE_TITLE, body: "<p>The log is filed.</p>" },
          },
        ],
      };
    return base(request);
  };
};

/** The glance's own page among the app's pages: the one drawing the two counts. */
async function glancePageOf(app: InstalledApp): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        const browser = app.page.context().browser();
        const pages = (browser?.contexts() ?? [app.page.context()]).flatMap((c) => c.pages());
        for (const page of pages) {
          if (page.isClosed() || !page.url().startsWith("data:text/html")) continue;
          if (await page.locator("#shape").count()) found = page;
        }
        return found !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return found as Page;
}

/** The card overlay's page, the one whose document carries its attribute and is visible. */
async function overlayPage(app: InstalledApp): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        const browser = app.page.context().browser();
        const pages = (browser?.contexts() ?? [app.page.context()]).flatMap((c) => c.pages());
        for (const page of pages) {
          if (page.isClosed()) continue;
          const shown = await page
            .evaluate(
              (attribute) =>
                document.documentElement.hasAttribute(attribute) &&
                document.visibilityState === "visible",
              CARD_OVERLAY_ATTRIBUTE,
            )
            .catch(() => false);
          if (shown) found = page;
        }
        return found !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return found as Page;
}

/** The glance's window among the app's windows: the tool window that sits at the top, not the card overlay's. */
function glanceWindow(appPid: number) {
  return (
    shownWindows([appPid]).find(
      (window) =>
        (window.exStyle & EX_STYLE.toolWindow) !== 0 &&
        window.right - window.left === px(GLANCE_WIDTH),
    ) ?? null
  );
}

test("on Windows the glance is off until General's switch turns it on, then sits at the top centre as a topmost tool window and shows the waiting card", async () => {
  test.setTimeout(20 * 60_000);
  // The exact build under test: the executable of the unpacked or installed build of the commit
  // being checked, named by the runner. Another installed copy on the PC is never picked up.
  const executable = process.env.INFINITARY_INSTALLED_APP?.trim();
  if (!executable) {
    throw new Error(
      "INFINITARY_INSTALLED_APP names the executable of the exact build under test (docs/glance.md, Checks).",
    );
  }
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    const digest = createHash("sha256").update(readFileSync(executable)).digest("hex");
    writeFileSync(join(evidence, "glance-build.txt"), `${executable}\nsha256 ${digest}\n`);
  }

  const app: InstalledApp = await launchInstalled({ scenarios: [glanceCards] });
  const appPid = app.process.pid ?? 0;
  let game: StandInGame | undefined;
  try {
    const { page } = app;
    // The primary display's scale to find the window by; the glance's own display sets it once it is found.
    scale = monitorAt(0, 0).scale;
    expect((await page.evaluate(() => window.infinitary.app.healthcheck())).platform).toBe("win32");
    const row = page.locator('[data-setting="glance"]');
    const toggle = row.getByRole("switch", { name: m.settingsGeneralGlance(), exact: true });

    await test.step("Settings → General shows the row off, and no glance window exists", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "General", exact: true }).click();
      await expect(row).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(glanceWindow(appPid)).toBe(null);
    });

    await test.step("the first mate puts up a decision that waits, and turning the switch on shows the glance", async () => {
      await page.keyboard.press("Escape");
      const input = promptInput(page);
      await input.click();
      await input.fill(OVERLAY_CARD_PROMPT);
      await input.press("Enter");
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.infinitary.cards.list())).some(
              (card) => card.title === OVERLAY_CARD_TITLE,
            ),
          { timeout: 120_000 },
        )
        .toBe(true);
      // A note beside it, which asks for nothing: the overlay's own pick would be the decision.
      await page.keyboard.press("Escape");
      await input.click();
      await input.fill(NOTE_PROMPT);
      await input.press("Enter");
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.infinitary.cards.list())).some(
              (card) => card.title === NOTE_TITLE,
            ),
          { timeout: 120_000 },
        )
        .toBe(true);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "General", exact: true }).click();
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
    });

    await test.step("with the app's window put away, the glance is a topmost tool window 6 pixels below the top centre", async () => {
      const own = shownWindows([appPid]).find(
        (window) => (window.exStyle & EX_STYLE.toolWindow) === 0,
      );
      if (!own) throw new Error("The app shows no window");
      const minimize = page.getByRole("button", { name: m.shellTopBarMinimize(), exact: true });
      const box = await minimize.boundingBox();
      if (!box) throw new Error("The minimise button is not on the page");
      clickAt(
        Math.round(own.left + (box.x + box.width / 2) * scale),
        Math.round(own.top + (box.y + box.height / 2) * scale),
      );
      await expect.poll(() => frontWindow().pid, { timeout: 15_000 }).not.toBe(appPid);
      await expect.poll(() => glanceWindow(appPid) !== null, { timeout: 30_000 }).toBe(true);
      const glance = glanceWindow(appPid);
      if (!glance) throw new Error("The glance shows no window");
      // Placed from the display it is on (its whole rectangle), whatever the display's scale.
      const display = monitorAt(glance.left + 1, glance.top + 1);
      scale = display.scale;
      expect(glance.exStyle & EX_STYLE.topmost).toBe(EX_STYLE.topmost);
      expect(glance.exStyle & EX_STYLE.appWindow).toBe(0);
      expect(glance.top).toBe(display.top + px(GAP));
      expect(glance.right - glance.left).toBe(px(GLANCE_WIDTH));
      expect(
        Math.abs((glance.left + glance.right) / 2 - (display.left + display.right) / 2),
      ).toBeLessThanOrEqual(1);
      // It never takes the front: the window in front is still not the app's.
      expect(frontWindow().pid).not.toBe(appPid);
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        screenshot(join(evidence, "glance-windows.png"));
      }
    });

    await test.step("clicks outside the drawn bar, and in its rounded corners, pass through the window to the program beneath, and clicks on the bar land on it", async () => {
      const glance = glanceWindow(appPid);
      if (!glance) throw new Error("The glance shows no window");
      const middle = Math.round((glance.left + glance.right) / 2);
      // The window is 288 wide and tall enough for the list; the bar is the 120 x 28 strip at its top centre.
      expect(windowAt(middle, glance.top + px(BAR_HEIGHT / 2)).hwnd).toBe(glance.hwnd);
      const beside = windowAt(glance.left + px(8), glance.top + px(BAR_HEIGHT / 2));
      const below = windowAt(middle, glance.top + px(BAR_HEIGHT + 80));
      const edge = windowAt(middle + px(BAR_WIDTH / 2 + 12), glance.top + px(BAR_HEIGHT / 2));
      // The bar's rounded bottom corners are drawn transparent: the pixel in the corner is the program's, not the window's.
      const corner = windowAt(
        middle - px(BAR_WIDTH / 2) + px(1),
        glance.top + px(BAR_HEIGHT) - px(1),
      );
      expect([beside.hwnd, below.hwnd, edge.hwnd, corner.hwnd]).not.toContain(glance.hwnd);
      // A program placed under the window's empty part gets a real click there.
      const under = await startStandInGame(
        join(scratchDir("glance-under-"), "under.log"),
        "Stand-in window under the glance",
        {
          // Wide enough to take the press beside the glance too: a press on another window would raise it over this one.
          left: glance.left - px(240),
          top: glance.top + px(BAR_HEIGHT + 20),
          width: px(GLANCE_WIDTH + 240),
          height: px(160),
          // An ordinary window: a topmost one started after the glance sits above it, not beneath.
          topmost: false,
        },
      );
      game = under;
      clickAt(middle, glance.top + px(BAR_HEIGHT + 80));
      await expect
        .poll(() => under.events().some((event) => event.kind === "click"), { timeout: 15_000 })
        .toBe(true);
      const clicks = () => under.events().filter((event) => event.kind === "click").length;
      // While the list is open it takes the clicks in the room it draws; the program under it gets none.
      clickAt(middle, glance.top + px(BAR_HEIGHT / 2));
      await expect
        .poll(() => windowAt(middle, glance.top + px(BAR_HEIGHT + 80)).hwnd, { timeout: 10_000 })
        .toBe(glance.hwnd);
      const whileOpen = clicks();
      // A press somewhere else ends the pointer's rest: the list goes, and the room is the program's again at once.
      clickAt(glance.left - px(200), glance.top + px(BAR_HEIGHT + 80));
      await expect
        .poll(() => windowAt(middle, glance.top + px(BAR_HEIGHT + 80)).hwnd, { timeout: 10_000 })
        .not.toBe(glance.hwnd);
      // The press beside it has reached the program before the next one is counted.
      await expect.poll(clicks, { timeout: 15_000 }).toBeGreaterThan(whileOpen);
      const closed = clicks();
      clickAt(middle, glance.top + px(BAR_HEIGHT + 80));
      await expect.poll(clicks, { timeout: 15_000 }).toBeGreaterThan(closed);
      under.end();
      game = undefined;
    });

    await test.step("a real pointer resting on the bar opens the list, and a real click on the row of a note opens that note, not the decision the overlay would pick", async () => {
      const glance = glanceWindow(appPid);
      if (!glance) throw new Error("The glance shows no window");
      const middle = Math.round((glance.left + glance.right) / 2);
      const before = shownWindows([appPid]).length;
      // The pointer goes to the bar and stays: a click there changes nothing, and the rest opens the list.
      clickAt(middle, glance.top + px(BAR_HEIGHT / 2));
      // The row's own place, measured on the glance's page, not worked out from the list's layout.
      const glancePage = await glancePageOf(app);
      const row = glancePage.locator("#list [data-row]", { hasText: NOTE_TITLE });
      await expect(row).toBeVisible({ timeout: 10_000 });
      const box = await row.boundingBox();
      if (!box) throw new Error("The note's row has no place on the page");
      const rowX = glance.left + Math.round((box.x + box.width / 2) * scale);
      const rowY = glance.top + Math.round((box.y + box.height / 2) * scale);
      await expect.poll(() => windowAt(rowX, rowY).hwnd, { timeout: 10_000 }).toBe(glance.hwnd);
      clickAt(rowX, rowY);
      await expect
        .poll(() => shownWindows([appPid]).length, { timeout: 30_000 })
        .toBeGreaterThan(before);
      // The row opened its own card: the overlay shows the note, though the decision is the one it would pick unasked.
      const overlay = await overlayPage(app);
      await expect(overlay.getByRole("region", { name: NOTE_TITLE, exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        overlay.getByRole("region", { name: OVERLAY_CARD_TITLE, exact: true }),
      ).toHaveCount(0);
      if (evidence) screenshot(join(evidence, "glance-windows-overlay.png"));
      // Escape sends the overlay away, so the next step starts with only the glance up.
      pressKeys(VK.escape);
      await expect
        .poll(() => shownWindows([appPid]).length, { timeout: 15_000 })
        .toBeLessThanOrEqual(before);
    });

    await test.step("a program that fills the screen hides the glance at once, and it comes back when the program ends", async () => {
      const covered = await startStandInGame(
        join(scratchDir("glance-game-"), "game.log"),
        "Stand-in full-screen game",
      );
      game = covered;
      await expect.poll(() => frontWindow().pid, { timeout: 15_000 }).toBe(covered.pid);
      // The stand-in has no title bar and fills the primary display, as a borderless full-screen game does.
      await expect.poll(() => glanceWindow(appPid) === null, { timeout: 6_000 }).toBe(true);
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        writeFileSync(join(evidence, "notification-state.txt"), String(notificationState()));
        screenshot(join(evidence, "glance-windows-fullscreen.png"));
      }
      covered.end();
      game = undefined;
      await expect.poll(() => glanceWindow(appPid) !== null, { timeout: 6_000 }).toBe(true);
    });

    await test.step("a program already in front that goes full screen hides the glance, and it returns when the program ends", async () => {
      // Review of the change, item 10: no timer runs, so the move to full screen has to be heard.
      const windowed = await startStandInGame(
        join(scratchDir("glance-fill-"), "game.log"),
        "Stand-in windowed game",
        undefined,
        true,
      );
      game = windowed;
      await expect.poll(() => frontWindow().pid, { timeout: 15_000 }).toBe(windowed.pid);
      // Still a window with a title bar: the glance stays.
      await expect.poll(() => glanceWindow(appPid) !== null, { timeout: 6_000 }).toBe(true);
      windowed.fillScreen();
      await expect.poll(() => glanceWindow(appPid) === null, { timeout: 6_000 }).toBe(true);
      if (evidence) screenshot(join(evidence, "glance-windows-fill-while-front.png"));
      windowed.end();
      game = undefined;
      await expect.poll(() => glanceWindow(appPid) !== null, { timeout: 6_000 }).toBe(true);
    });
  } finally {
    game?.end();
    await app.close();
  }
});
