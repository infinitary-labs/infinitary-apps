import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import {
  STOOD_IN_NOTIFICATIONS,
  type StoodInNotification,
} from "../../src/main/host/notificationCenterStandIn";
import { CARD_OVERLAY_ATTRIBUTE } from "../../src/shared/cardOverlay";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { say } from "./claudeSeat";
import { launchApp } from "./launch";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE, startMockProvider } from "./mockProvider";
import { heroShotShowing } from "./pictures";
import { shownCard } from "./stack";
import { pressWindowKey, untilWindowCommands } from "./windowKeys";

/**
 * The glance at the top of each screen (docs/glance.md; the maintainer's plan for
 * the Notch, points 3, 5, 6, 8 and 9): its switch in Settings, General, the two
 * counts, the list after a pointer rest, and a new card's words in place of the
 * system notification, with a click on a row or the pop asking the card overlay
 * to open on that card. The app's own window is hidden, as every journey's is, so
 * nothing of the app is in front and the glance shows.
 */

const CHART = "Chart the harbour";
const PAINT = "Paint the boathouse";

function seedCard(dir: string, title: string, id: string) {
  const db = openDatabase(dir);
  new CardStore(db).upsert({
    id,
    author: "firstmate",
    priority: 50,
    meta: "harbour",
    status: "ready",
    createdAt: Date.now(),
    title,
    body: "<p>Ready when you are.</p>",
    actions: [
      { id: "yes", label: "Yes", variant: "primary" },
      { id: "no", label: "No", variant: "secondary" },
    ],
  });
  db.close();
}

/** The glance's own page: the one window whose page draws the two counts. */
async function glancePage(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(async () => {
      for (const page of app.windows()) {
        if (page.url().startsWith("data:text/html") && (await page.locator("#shape").count()))
          found = page;
      }
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

/** The card overlay's page: the one whose document carries its attribute. */
async function overlayPage(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const each of app.windows()) {
          const is = await each
            .evaluate(
              (attribute) => document.documentElement.hasAttribute(attribute),
              CARD_OVERLAY_ATTRIBUTE,
            )
            .catch(() => false);
          if (is) found = each;
        }
        return found !== undefined;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return found as Page;
}

/** Shows the first mate named from the top line's menu, by its key, as the several-first-mates journey does. */
async function pick(app: ElectronApplication, page: Page, name: string) {
  await untilWindowCommands(page, 30_000);
  await pressWindowKey(app, "i", ["meta"]);
  const menu = page.getByRole("menu", { name: m.devicesFirstMatesMenu() });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitemradio", { name: new RegExp(`^${name}`) });
  for (
    let step = 0;
    step < 4 && !(await item.evaluate((node) => node === document.activeElement));
    step++
  )
    await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
}

function posted(app: ElectronApplication) {
  return app.evaluate(
    (_electron, key) =>
      (
        (globalThis as Record<symbol, unknown>)[Symbol.for(key)] as
          | Omit<StoodInNotification, "click">[]
          | undefined
      )?.length ?? 0,
    STOOD_IN_NOTIFICATIONS.description ?? "",
  );
}

test("the glance is off until its switch in General is turned on, then shows the counts and a list on a rest", async () => {
  test.setTimeout(240_000);
  const home = scratchDir("glance-home-");
  seedCard(home, CHART, "card-chart-the-harbour");
  seedCard(home, PAINT, "card-paint-the-boathouse");
  const launched = await launchApp({
    userDataDir: home,
    env: { INFINITARY_GLANCE: "1", INFINITARY_NOTIFICATIONS_STAND_IN: "1" },
  });
  try {
    const { app, page } = launched;
    // Off by default, kept by this computer.
    expect(await page.evaluate(() => window.infinitary.glance.settings())).toEqual({
      on: false,
      absent: false,
    });
    expect(app.windows().filter((each) => each.url().startsWith("data:text/html"))).toHaveLength(0);

    // The switch is the row in General, beside Notifications.
    await page.evaluate(() => window.infinitary.glance.set({ on: true }));
    const glance = await glancePage(app);
    await expect(glance.locator("#right")).toHaveText("2");
    await expect(glance.locator("#left")).toHaveText("0");
    await expect(glance.locator("#right")).toHaveAttribute(
      "aria-label",
      `${m.glanceLabelWaiting()}: 2`,
    );
    await expect(glance.locator("#list")).toBeHidden();

    // A rest of the pointer on the shape drops the list under the counts.
    await glance.locator("#shape").dispatchEvent("mouseenter");
    await expect(glance.locator("#list [data-row]")).toHaveCount(2);
    await expect(glance.locator("#list")).toContainText(CHART);
    await expect(glance.locator("#list")).toContainText(PAINT);
    await glance.locator("#shape").dispatchEvent("mouseleave");
    await expect(glance.locator("#list")).toBeHidden();

    // Turned off, it goes and keeps nothing on the screen.
    await page.evaluate(() => window.infinitary.glance.set({ on: false }));
    await expect
      .poll(() =>
        glance
          .locator("#shape")
          .isVisible()
          .catch(() => false),
      )
      .toBe(false);
  } finally {
    await launched.close();
  }
});

test("a new card's words show as the glance's pop, no system notification is posted, and a click asks the card overlay to open", async () => {
  test.setTimeout(240_000);
  const launched = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_GLANCE: "1", INFINITARY_NOTIFICATIONS_STAND_IN: "1" },
  });
  try {
    const { app, page } = launched;
    await page.evaluate(() => window.infinitary.glance.set({ on: true }));
    // Nothing waits yet, so nothing shows: the glance's window comes with the first card.
    const arrival = say(page, `${ANSWER_PROMPT_MARKER} is the harbour charted?`);
    const glance = await glancePage(app);
    // The card's arrival raises the waiting count in place and drops one line under the counts.
    await expect(glance.locator("#pop")).toBeVisible({ timeout: 60_000 });
    await arrival;
    await expect(glance.locator("#right")).toHaveText("1");
    await expect(glance.locator("#pop [data-body]")).not.toBeEmpty();
    await expect(glance.locator("#line")).toBeVisible();
    // Only when asked: the release note's picture pair, the pop drawn over a stand-in desktop.
    const pictures = process.env.INFINITARY_GLANCE_PICTURES;
    if (pictures) {
      await heroShotShowing(
        glance,
        {
          region: glance.locator("#shape"),
          name: "glance-at-the-top-of-the-screen",
          dir: pictures,
        },
        async (theme) => {
          await glance.evaluate(
            (color) => {
              // Held still: the shape has finished growing, with no move left in the picture.
              if (!document.getElementById("still")) {
                const style = document.createElement("style");
                style.id = "still";
                style.textContent =
                  "*, *::before, *::after { transition: none !important; animation: none !important; }";
                document.head.append(style);
              }
              document.body.style.background = color;
            },
            theme === "light" ? "#dfe6ee" : theme === "dark" ? "#1c2430" : "transparent",
          );
        },
      );
    }
    // The words went to the pop, not to the system's notifications.
    expect(await posted(app)).toBe(0);
    // A click on it opens the card overlay on that very card: its panel is a window of the app
    // besides the glance and the hidden one, and the card it shows is the one that popped.
    const [card] = await page.evaluate(() => window.infinitary.cards.list());
    if (!card) throw new Error("The decision put up no card");
    const before = app.windows().length;
    await glance.locator("#pop").click();
    await expect.poll(() => app.windows().length, { timeout: 30_000 }).toBeGreaterThan(before);
    const overlay = await overlayPage(app);
    await expect(overlay.getByRole("region", { name: card.title, exact: true })).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    await launched.close();
  }
});

test("a click on a pop opens its own card from the other first mate, and a click on a row shows another card in the overlay already up", async () => {
  test.setTimeout(360_000);
  const homePro = scratchDir("glance-pro-");
  seedCard(homePro, CHART, "card-chart-the-harbour");
  const homeMini = scratchDir("glance-mini-");
  seedCard(homeMini, PAINT, "card-paint-the-boathouse");
  const provider = await startMockProvider();
  const pro = await launchApp({
    userDataDir: homePro,
    reuseMockProvider: provider,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro" },
  });
  const mini = await launchApp({
    userDataDir: homeMini,
    reuseMockProvider: provider,
    env: {
      INFINITARY_DEVICE_NAME: "Mac mini",
      INFINITARY_GLANCE: "1",
      INFINITARY_NOTIFICATIONS_STAND_IN: "1",
    },
  });
  try {
    const invite = await pro.page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
    await mini.page.evaluate((link) => {
      void window.infinitary.devices.join(link);
    }, invite.link);
    await expect(mini.page.locator("[data-first-mate-switcher]")).toBeVisible({ timeout: 60_000 });
    // Joining shows the other first mate; the window goes back to its own before anything pops.
    await pick(mini.app, mini.page, "Mac mini");
    await expect(mini.page.locator("[data-first-mate-own]")).toBeVisible({ timeout: 30_000 });
    await expect(shownCard(mini.page, PAINT)).toBeVisible({ timeout: 30_000 });
    await mini.page.evaluate(() => window.infinitary.glance.set({ on: true }));
    const glance = await glancePage(mini.app);

    await test.step("a pop from the other first mate opens that first mate's own card, not the one this window shows", async () => {
      // The window shows its own first mate and its own card; the other one answers with a note.
      await say(pro.page, `${ANSWER_PROMPT_MARKER} is the harbour charted?`);
      await expect(glance.locator("#pop")).toBeVisible({ timeout: 60_000 });
      await glance.locator("#pop").click();
      const overlay = await overlayPage(mini.app);
      await expect(
        overlay.getByRole("region", { name: MOCK_ANSWER_TITLE, exact: true }),
      ).toBeVisible({ timeout: 60_000 });
      await expect(overlay.getByRole("region", { name: PAINT, exact: true })).toHaveCount(0);
      // The click did what the notification's click does first: the window now shows the other first mate.
      await expect(mini.page.locator("[data-first-mate-own]")).toHaveCount(0, { timeout: 30_000 });
    });

    await test.step("a row clicked while the overlay is up shows that card there instead of closing it", async () => {
      await glance.locator("#shape").dispatchEvent("mouseenter");
      await glance.locator("#list [data-row]", { hasText: CHART }).click({ timeout: 60_000 });
      const overlay = await overlayPage(mini.app);
      await expect(overlay.getByRole("region", { name: CHART, exact: true })).toBeVisible({
        timeout: 30_000,
      });
    });
  } finally {
    await mini.close();
    await pro.close();
    await provider.close();
  }
});
