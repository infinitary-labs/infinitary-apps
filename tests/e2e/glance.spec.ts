import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import {
  STOOD_IN_NOTIFICATIONS,
  type StoodInNotification,
} from "../../src/main/host/notificationCenterStandIn";
import { CARD_OVERLAY_ATTRIBUTE } from "../../src/shared/cardOverlay";
import { OWN_FIRST_MATE } from "../../src/shared/firstMates";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { say } from "./claudeSeat";
import { launchApp } from "./launch";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE, startMockProvider } from "./mockProvider";
import { heroShotShowing } from "./pictures";
import { recordCard } from "./rails";
import { captainWords } from "./scenarios/agentsReach";
import { shownCard, shownEntry } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { pressWindowKey, runFromSearch, untilWindowCommands } from "./windowKeys";

/**
 * The glance at the top of each screen (docs/glance.md; the maintainer's plan for
 * the Notch, points 3, 5, 6, 8 and 9): its switch in Settings, General, the two
 * counts, the list after a pointer rest, and a new card's words in place of the
 * system notification, with a click on a row or the pop asking the card overlay
 * to open on that card. The app's own window is hidden, as every journey's is, so
 * nothing of the app is in front and the glance shows.
 */

/** The glance is a Mac and Windows feature: on Linux it is absent, and its portable parts are the page and state tests. */
const SAMPLE_ASK = "File a card asking whether the harbour is charted";
const SAMPLE_CARD_TITLE = "Is the harbour charted?";
const NO_GLANCE =
  "the glance is for a Mac and a Windows PC; its page and state are tested without a desktop";
/** Words typed into a card's reply field and not sent, which a switch of first mate must not lose. */
const DRAFT = "check the harbour lights";

const CHART = "Chart the harbour";
const CHART_ID = "card-chart-the-harbour";
const PAINT = "Paint the boathouse";
const PAINT_ID = "card-paint-the-boathouse";
const WORKING = "Sound the channel";
const WORKING_TASK_ID = "task-sound-the-channel";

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

function seedWorkingTask(dir: string) {
  const db = openDatabase(dir);
  // Work the first mate holds counts as working with no crewmate running it.
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: WORKING_TASK_ID,
    title: WORKING,
    status: "queued",
    shape: { kind: "implement", doer: "firstmate" },
  });
  tasks.starts.handToFirstmate(WORKING_TASK_ID, "host");
  db.close();
}

test("the glance is off until its switch in General is turned on, then shows the counts and a list on a rest", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", NO_GLANCE);
  test.setTimeout(240_000);
  const home = scratchDir("glance-home-");
  seedCard(home, CHART, CHART_ID);
  seedCard(home, PAINT, PAINT_ID);
  seedWorkingTask(home);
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
    await expect(glance.locator("#left")).toHaveText("1");
    await expect(glance.locator("#right")).toHaveAttribute(
      "aria-label",
      `${m.glanceLabelWaiting()}: 2`,
    );
    await expect(glance.locator("#list")).toBeHidden();

    // A rest of the pointer on the shape drops the list under the counts.
    await glance.locator("#shape").dispatchEvent("mouseenter");
    const drawn = glance.locator("#list [data-row]");
    await expect(drawn).toHaveCount(3);
    // In the order command search lists them below, each row opening its own card or task.
    await expect(drawn.nth(0)).toHaveAttribute("data-card", CHART_ID);
    await expect(drawn.nth(0)).toContainText(CHART);
    await expect(drawn.nth(1)).toHaveAttribute("data-card", PAINT_ID);
    await expect(drawn.nth(1)).toContainText(PAINT);
    await expect(drawn.nth(2)).toHaveAttribute("data-task", WORKING_TASK_ID);
    await expect(drawn.nth(2)).toContainText(WORKING);
    await glance.locator("#shape").dispatchEvent("mouseleave");
    await expect(glance.locator("#list")).toBeHidden();

    // The glance never takes the focus, so the keyboard reaches the same cards through command search.
    await untilWindowCommands(page, 30_000);
    await runFromSearch(app, page, "cards.listed");
    const search = page.locator("[data-command-search]");
    const rows = search.locator("[role=option]");
    await expect(rows).toHaveCount(3);
    // The same shortlist in the same order: the waiting cards as the stack holds them, then the working task.
    await expect(rows.nth(0)).toHaveAttribute("data-command-card", CHART_ID);
    await expect(rows.nth(1)).toHaveAttribute("data-command-card", PAINT_ID);
    await expect(rows.nth(2)).toHaveAttribute("data-command-task", WORKING_TASK_ID);
    await expect(shownEntry(page)).toHaveAttribute("data-stage-entry-id", CHART_ID);
    // The second card, not the one the stack already shows.
    await page.keyboard.press("ArrowDown");
    const chosen = search.locator('[role=option][aria-selected="true"]');
    await expect(chosen).toHaveAttribute("data-command-card", PAINT_ID);
    await page.keyboard.press("Enter");
    await expect(search).toHaveCount(0);
    await expect(shownEntry(page)).toHaveAttribute("data-stage-entry-id", PAINT_ID);
    await expect(shownCard(page, PAINT)).toBeVisible();

    // The working task, last in the list, opens its record.
    await runFromSearch(app, page, "cards.listed");
    await expect(rows).toHaveCount(3);
    await page.keyboard.press("ArrowUp");
    await expect(chosen).toHaveAttribute("data-command-task", WORKING_TASK_ID);
    await page.keyboard.press("Enter");
    await expect(search).toHaveCount(0);
    await expect(recordCard(page)).toHaveAttribute("data-task-record", WORKING_TASK_ID);
    await expect(recordCard(page)).toContainText(WORKING);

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

test("a new card's words show as the glance's pop, no system notification is posted, and a click asks the card overlay to open", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", NO_GLANCE);
  test.setTimeout(240_000);
  const launched = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_GLANCE: "1", INFINITARY_NOTIFICATIONS_STAND_IN: "1" },
  });
  try {
    const { app, page } = launched;
    await page.evaluate(() => window.infinitary.glance.set({ on: true }));
    // Nothing waits yet, so nothing shows: the glance's window comes with the first card.
    // The mock first mate files one recognizable card, so the pop and the release picture show a real title.
    launched.mockProvider?.scriptFirstmateTurn(captainWords(SAMPLE_ASK), [
      {
        name: "emit_card",
        args: { title: SAMPLE_CARD_TITLE, body: "<p>The chart is ready for you to read.</p>" },
      },
    ]);
    const arrival = say(page, SAMPLE_ASK);
    const glance = await glancePage(app);
    // The card's arrival raises the waiting count in place and drops one line under the counts.
    await expect(glance.locator("#pop")).toBeVisible({ timeout: 60_000 });
    await arrival;
    await expect(glance.locator("#right")).toHaveText("1");
    await expect(glance.locator("#pop [data-body]")).toHaveText(SAMPLE_CARD_TITLE);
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

test("a click on a pop opens its own card from the other first mate, a row shows another card in the overlay already up, and unsent words survive a switch", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", NO_GLANCE);
  test.setTimeout(360_000);
  const homePro = scratchDir("glance-pro-");
  seedCard(homePro, CHART, CHART_ID);
  const homeMini = scratchDir("glance-mini-");
  seedCard(homeMini, PAINT, PAINT_ID);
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

    let held: Page | undefined;
    await test.step("a pop from the other first mate opens that first mate's own card, not the one this window shows", async () => {
      // The window shows its own first mate and its own card; the other one answers with a note.
      await say(pro.page, `${ANSWER_PROMPT_MARKER} is the harbour charted?`);
      await expect(glance.locator("#pop")).toBeVisible({ timeout: 60_000 });
      await glance.locator("#pop").click();
      const overlay = await overlayPage(mini.app);
      held = overlay;
      await expect(
        overlay.getByRole("region", { name: MOCK_ANSWER_TITLE, exact: true }),
      ).toBeVisible({ timeout: 60_000 });
      await expect(overlay.getByRole("region", { name: PAINT, exact: true })).toHaveCount(0);
      // The click did what the notification's click does first: the window now shows the other first mate.
      await expect(mini.page.locator("[data-first-mate-own]")).toHaveCount(0, { timeout: 30_000 });
    });

    await test.step("a row clicked while the overlay is up replaces the card in that same panel, with no close", async () => {
      const overlay = held;
      if (!overlay) throw new Error("The pop opened no overlay");
      await glance.locator("#shape").dispatchEvent("mouseenter");
      await glance.locator("#list [data-row]", { hasText: CHART }).click({ timeout: 60_000 });
      // The page that was already up now shows the other card, and it never closed.
      await expect(overlay.getByRole("region", { name: CHART, exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        overlay.getByRole("region", { name: MOCK_ANSWER_TITLE, exact: true }),
      ).toHaveCount(0);
      expect(overlay.isClosed()).toBe(false);
      expect(await overlayPage(mini.app)).toBe(overlay);
    });

    await test.step("words typed in the overlay's reply field and not sent survive a switch of first mate from the window", async () => {
      const overlay = held;
      if (!overlay) throw new Error("The pop opened no overlay");
      const proId = (await mini.page.evaluate(() => window.infinitary.devices.firstMates())).shown;
      const field = overlay.locator("[data-card-reply] textarea").first();
      await field.click();
      await field.pressSequentially(DRAFT);
      // The window switches back to its own first mate at once: the overlay settles its words first, which starts the app's pages over.
      await mini.page.evaluate(
        (own) => window.infinitary.devices.showFirstMate(own),
        OWN_FIRST_MATE,
      );
      await expect(mini.page.locator("[data-first-mate-own]")).toBeVisible({ timeout: 30_000 });
      // The other first mate still holds them: showing it again reads its card's draft with the words.
      await mini.page.evaluate((id) => void window.infinitary.devices.showFirstMate(id), proId);
      await expect(mini.page.locator("[data-first-mate-own]")).toHaveCount(0, { timeout: 30_000 });
      await expect
        .poll(
          async () =>
            (
              (await mini.page
                .evaluate(() => window.infinitary.cards.drafts?.())
                .catch(() => [])) ?? []
            ).map((draft) => draft.words),
          { timeout: 30_000 },
        )
        .toContain(DRAFT);
    });
  } finally {
    await mini.close();
    await pro.close();
    await provider.close();
  }
});
