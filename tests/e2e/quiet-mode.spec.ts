import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { TYPING_PAUSE_MS } from "../../src/shared/typingPause";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { leaveSettings } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { APP_CATALOG_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { pressRow } from "./rails";
import { QUIET_CARDS, quietHeld } from "./scenarios/quietHeld";
import { cardReply, pager, shownCard, shownEntry } from "./stack";
import {
  commandSearch,
  focusOn,
  pressKey,
  pressWindowKey,
  runFromSearch,
  someoneAtWindow,
  typeInto,
} from "./windowKeys";

/**
 * Issue #1801: an overall quiet mode, in which no new card comes to the
 * front or pops up on its own, each waiting in its task with a count of
 * what waits until the person asks for it; and, with quiet mode off, no new
 * card coming to the front while the person types until they send or stop
 * (docs/quiet-mode.md).
 */

type HeldCard = (typeof QUIET_CARDS)[keyof typeof QUIET_CARDS];

const SEEDED = { id: "crane-card", title: "Book the crane for Tuesday" } as const;

const PILOT_BOAT = {
  taskId: "pilot-boat",
  taskTitle: "Find a pilot boat for Thursday",
  cardId: "pilot-boat-card",
  title: "Which pilot boat for Thursday",
} as const;

/** Real typing speed, so words keep going in while a card arrives. */
const KEY_DELAY_MS = 60;

const marker = (page: Page) => page.locator("[data-quiet-marker]");

const quietSetting = async (page: Page) =>
  (await page.evaluate(() => window.infinitary.settings.getPreferences())).appearance.quietMode ??
  false;

/** The id the card store gave the open card with this title, if one is open. */
const openCardId = (page: Page, title: string) =>
  page.evaluate(
    async (wanted) =>
      (await window.infinitary.cards.list()).find((card) => card.title === wanted)?.id,
    title,
  );

/** Asks for a card from the main box; the first mate raises it only once released. */
async function askHeld(launched: LaunchedApp, card: HeldCard): Promise<void> {
  const provider = launched.mockProvider;
  if (!provider) throw new Error("Holding a card needs the mock provider");
  await waitForFirstmateIdle(launched.page);
  const held = provider.heldThreadAnswers();
  const input = promptInput(launched.page);
  await focusOn(input);
  await input.fill(card.ask);
  await pressKey(input, "Enter");
  await expect.poll(() => provider.heldThreadAnswers()).toBe(held + 1);
}

/** Lets the oldest held card go, returning once the card store holds it. */
async function release(launched: LaunchedApp, card: HeldCard): Promise<void> {
  launched.mockProvider?.releaseThreadAnswer(1);
  await expect.poll(() => openCardId(launched.page, card.title)).toBeDefined();
}

function seedCrane(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  upsertCrane(new CardStore(db));
  db.close();
}

function upsertCrane(store: CardStore): void {
  store.upsert({
    id: SEEDED.id,
    author: "firstmate",
    priority: 25,
    title: SEEDED.title,
    meta: "firstmate",
    body: "<p>The crane is free on Tuesday morning.</p>",
    actions: [{ id: "book", label: "Book it", default: true }],
    status: "ready",
    createdAt: 1000,
  });
}

/** The crane card beside a task whose own card asks which pilot boat to book; returns the task's key. */
function seedCraneAndPilotBoat(userDataDir: string): string {
  const db = openDatabase(userDataDir);
  const { key } = seedTask(new TaskService({ db, strict: true }), {
    id: PILOT_BOAT.taskId,
    title: PILOT_BOAT.taskTitle,
    status: "idle",
    startPolicy: "on-request",
  });
  const store = new CardStore(db);
  upsertCrane(store);
  store.upsert({
    id: PILOT_BOAT.cardId,
    taskId: PILOT_BOAT.taskId,
    author: "crewmate",
    priority: 25,
    title: PILOT_BOAT.title,
    meta: "crew",
    body: "<p>Two pilot boats are free on Thursday; the harbour office needs a name by noon.</p>",
    actions: [
      { id: "north", label: "North boat", default: true },
      { id: "south", label: "South boat" },
    ],
    status: "ready",
    createdAt: 2000,
  });
  db.close();
  return key;
}

test("quiet mode keeps every card waiting until the person asks, counts them, and survives a restart", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-quiet-mode-");
  seedCrane(userDataDir);
  let launched = await launchApp({ scenarios: [quietHeld], userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    await expect(shownCard(page, SEEDED.title)).toBeVisible();
    await expect(marker(page)).toHaveCount(0);

    await test.step("the Appearance switch turns it on and takes the shown card off the stage", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Appearance", exact: true }).click();
      const quiet = page.locator('[data-setting="quiet-mode"]').getByRole("switch");
      await expect(quiet).toHaveAttribute("aria-checked", "false");
      await quiet.click();
      await expect.poll(() => quietSetting(page)).toBe(true);
      await leaveSettings(page);
      await expect(shownEntry(page)).toHaveCount(0);
      await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 1 }));
      expect(await openCardId(page, SEEDED.title)).toBe(SEEDED.id);
    });

    await test.step("the command turns it off, bringing the card back, and on again", async () => {
      await runFromSearch(app, page, "cards.quiet");
      await expect.poll(() => quietSetting(page)).toBe(false);
      await expect(marker(page)).toHaveCount(0);
      await expect(shownCard(page, SEEDED.title)).toBeVisible();
      await runFromSearch(app, page, "cards.quiet");
      await expect.poll(() => quietSetting(page)).toBe(true);
      await expect(shownEntry(page)).toHaveCount(0);
    });

    await test.step("new cards, one declared to take the stage among them, wait and are counted", async () => {
      await askHeld(launched, QUIET_CARDS.tide);
      await release(launched, QUIET_CARDS.tide);
      await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 2 }));
      await askHeld(launched, QUIET_CARDS.pilot);
      await release(launched, QUIET_CARDS.pilot);
      await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 3 }));
      await expect(shownEntry(page)).toHaveCount(0);
    });

    await test.step("coming back to the window finds the message box, not the card that came meanwhile", async () => {
      await askHeld(launched, QUIET_CARDS.berth);
      // A launched page keeps its own focus however the window moves, so the
      // window's leaving and return are sent as the window says them: to the
      // main process, which tells the core, and to the page.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.emit("blur"));
      await page.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
      await release(launched, QUIET_CARDS.berth);
      await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 4 }));
      await someoneAtWindow(app, page);
      await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
      await expect(shownEntry(page)).toHaveCount(0);
      await expect(promptInput(page)).toBeFocused();
    });

    await test.step("the first mate's show-card brings just that card, and quiet mode stays on", async () => {
      const cardId = await openCardId(page, QUIET_CARDS.tide.title);
      await askFirstmate(
        page,
        APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action: "show-card", value: { cardId } }),
      );
      await expect(shownCard(page, QUIET_CARDS.tide.title)).toBeVisible();
      await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 3 }));
      expect(await quietSetting(page)).toBe(true);
    });

    await test.step("a waiting card picked in command search comes too, named as waiting in quiet mode", async () => {
      const search = commandSearch(page);
      await pressWindowKey(app, "k", ["meta"]);
      await expect(search.field).toBeFocused();
      await search.field.fill("pilot boarding");
      const pilotId = await openCardId(page, QUIET_CARDS.pilot.title);
      const row = search.dialog.locator(`[data-command-card="${pilotId}"]`);
      await expect(row).toContainText(m.shellCardSearchQuiet());
      await row.click();
      await expect(search.dialog).toHaveCount(0);
      await expect(shownCard(page, QUIET_CARDS.pilot.title)).toBeVisible();
      await expect(pager(page, 2)).toBeVisible();
      await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 2 }));
    });

    await test.step("pressing the marker brings every waiting card", async () => {
      await pressKey(marker(page), "Enter");
      await expect(pager(page, 4)).toBeVisible();
      await expect(marker(page)).toHaveText(m.shellQuietMarker());
      await expect(
        shownCard(page, SEEDED.title).or(shownCard(page, QUIET_CARDS.berth.title)),
      ).toBeVisible();
      expect(await quietSetting(page)).toBe(true);
    });

    await test.step("a restart keeps quiet mode on, every card waiting again", async () => {
      await launched.close();
      launched = await launchApp({ scenarios: [quietHeld], userDataDir, withMockProvider: true });
      await expect(marker(launched.page)).toHaveText(m.shellQuietMarkerWaiting({ count: 4 }));
      await expect(shownEntry(launched.page)).toHaveCount(0);
    });
  } finally {
    await launched.close();
  }
});

// Issue #1801: "I would rather go to the work myself: click into a task to
// see what is waiting on me".
test("in quiet mode, pressing a task's row brings just that task's waiting card", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-quiet-task-row-");
  const key = seedCraneAndPilotBoat(userDataDir);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    await expect(shownEntry(page)).toHaveCount(1);
    await runFromSearch(app, page, "cards.quiet");
    await expect.poll(() => quietSetting(page)).toBe(true);
    await expect(shownEntry(page)).toHaveCount(0);
    await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 2 }));

    await pressRow(page, key);
    await expect(shownCard(page, PILOT_BOAT.title)).toBeVisible();
    await expect(marker(page)).toHaveText(m.shellQuietMarkerWaiting({ count: 1 }));
    expect(await quietSetting(page)).toBe(true);
    expect(await openCardId(page, SEEDED.title)).toBe(SEEDED.id);
  } finally {
    await launched.close();
  }
});

test("with quiet mode off, a card that would take the stage waits while the person types", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ scenarios: [quietHeld], withMockProvider: true });
  try {
    const { app, page } = launched;
    const input = promptInput(page);
    await waitForFirstmateIdle(page);
    await expect(shownEntry(page)).toHaveCount(0);

    await test.step("typing in the message box holds the card until the message is sent", async () => {
      await askHeld(launched, QUIET_CARDS.tide);
      await focusOn(input);
      await typeInto(input, "Remind the crew to check the ", { delay: KEY_DELAY_MS });
      await release(launched, QUIET_CARDS.tide);
      await typeInto(input, "mooring lines before dark", { delay: KEY_DELAY_MS });
      await expect(shownEntry(page)).toHaveCount(0);
      await pressKey(input, "Enter");
      await expect(shownCard(page, QUIET_CARDS.tide.title)).toBeVisible();
    });

    await test.step("words left in the box hold the card until typing pauses", async () => {
      await pressKey(page.getByRole("button", { name: "Answer now", exact: true }), "Enter");
      await expect(shownEntry(page)).toHaveCount(0);
      await askHeld(launched, QUIET_CARDS.berth);
      await focusOn(input);
      await typeInto(input, "Then ask the harbour ", { delay: KEY_DELAY_MS });
      await release(launched, QUIET_CARDS.berth);
      await typeInto(input, "master", { delay: KEY_DELAY_MS });
      const stopped = Date.now();
      await expect(shownEntry(page)).toHaveCount(0);
      await expect(shownCard(page, QUIET_CARDS.berth.title)).toBeVisible({
        timeout: TYPING_PAUSE_MS * 2,
      });
      expect(Date.now() - stopped).toBeGreaterThanOrEqual(TYPING_PAUSE_MS - 1_000);
      await expect(input).toHaveValue("Then ask the harbour master");
    });

    // docs/card-authoring.md, "Declared continuity": a declared card arriving
    // while the person types in the shown card waits as new, one page away.
    await test.step("typing in the shown card's reply lets a card declared to take the stage wait as new, one page away", async () => {
      // Words left in the main box keep the first mate listening.
      await input.fill("");
      await askHeld(launched, QUIET_CARDS.pilot);
      const reply = cardReply(page).field;
      await focusOn(reply);
      await typeInto(reply, "North dock", { delay: KEY_DELAY_MS });
      await release(launched, QUIET_CARDS.pilot);
      await expect(pager(page, 2)).toBeVisible();
      await typeInto(reply, " by the crane", { delay: KEY_DELAY_MS });
      await expect(shownCard(page, QUIET_CARDS.berth.title)).toBeVisible();
      await reply.fill("");
      await expect(pager(page, 2)).toBeVisible();
      await expect(shownCard(page, QUIET_CARDS.berth.title)).toBeVisible();
    });

    await test.step("typing in the message box holds a card declared to take the stage behind the shown card, which comes to the front once the message is sent", async () => {
      await askHeld(launched, QUIET_CARDS.lock);
      await focusOn(input);
      await typeInto(input, "Tell the pilot ", { delay: KEY_DELAY_MS });
      await release(launched, QUIET_CARDS.lock);
      await typeInto(input, "half past five", { delay: KEY_DELAY_MS });
      await expect(shownCard(page, QUIET_CARDS.berth.title)).toBeVisible();
      await expect(pager(page, 2)).toBeVisible();
      await pressKey(input, "Enter");
      await expect(shownCard(page, QUIET_CARDS.lock.title)).toBeVisible();
      await expect(pager(page, 3)).toBeVisible();
    });

    await test.step("cards the person brings back with Put every card aside or bring them back come at once while they type", async () => {
      await focusOn(input);
      await typeInto(input, "Ask who keeps ", { delay: KEY_DELAY_MS });
      await pressWindowKey(app, "m", ["meta", "alt", "shift"]);
      await expect(shownEntry(page)).toHaveCount(0);
      await typeInto(input, "the night watch", { delay: KEY_DELAY_MS });
      const asked = Date.now();
      await pressWindowKey(app, "m", ["meta", "alt", "shift"]);
      await expect(pager(page, 3)).toBeVisible();
      expect(Date.now() - asked).toBeLessThan(TYPING_PAUSE_MS / 2);
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("Ask who keeps the night watch");
    });
  } finally {
    await launched.close();
  }
});
