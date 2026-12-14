import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { panelHeaderButton, shownPanelCardBody } from "./panelCards";
import { seedPersonalWorkspace } from "./personalFixtures";
import { regionShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { clickInBody, SHOWN_ENTRY, shownEntry } from "./stack";

/**
 * A panel opens any card of a task as the task's own Cards tab opens it
 * (docs/ui-plugins.md, "Pointing and the view"; the captain's "Clicking a
 * card should bring up the card itself as if I'm clicking it from the
 * task"), driven through the card-history fixture under
 * tests/fixtures/panel-cards/: its rows come from `v_task_events_v1` by
 * `card_id`, each row's state from the task's `tasks.detail` cards, and a
 * click calls `point.openCard`. An open card comes forward, a put-aside one
 * comes back, an answered or closed one opens as the read-only past card,
 * and two cards of one title open as the two they are - from the rail and
 * from the panel's own card on the stack.
 */

const PANEL = "card-history";
const FIXTURE = join(process.cwd(), "tests", "fixtures", "panel-cards", PANEL);
const NAME = "Pick a name for the export";
const PLAN = "Read the release plan";

/** Each seeded card, its title and how it stands; two titles are shared on purpose. */
const CARDS = [
  { id: "card-chosen", title: NAME, end: "approve" },
  { id: "card-withdrawn", title: PLAN, end: "closed" },
  { id: "card-aside", title: PLAN, minimized: true },
  { id: "card-decide", title: NAME },
] as const;

function repo(dir: string): string {
  const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" });
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  // Unsigned whatever this computer's own git settings say, so seeding asks no signing program.
  git("-C", dir, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "init");
  return dir;
}

/** One task with four cards, raised and closed through the record's own writers. */
function seedHistory(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  const now = Date.now();
  let clock = now - 60 * 60_000;
  seedProject(db, {
    id: "repo-fm",
    path: repo(join(userDataDir, "fm")),
    name: "firstmate",
    setupKind: "clone",
    origin: "https://github.com/o/fm.git",
    runsOn: null,
    delivery: "direct-pr",
    addedAt: now,
    key: "FM3K",
  });
  const tasks = new TaskService({ db, strict: true, now: () => (clock += 60_000) });
  seedTask(tasks, {
    id: "export",
    repoId: "repo-fm",
    title: "Ship the export",
    status: "completed",
  });
  const cards = new CardStore(db);
  for (const card of CARDS) {
    clock += 60_000;
    cards.upsert({
      id: card.id,
      taskId: "export",
      title: card.title,
      author: "crewmate",
      priority: 50,
      meta: "crewmate",
      body: `<p>${card.title}, as card ${card.id} put it.</p>`,
      status: "ready",
      createdAt: clock,
      actions: [
        { id: "later", label: "Not now" },
        { id: "approve", label: "Approve", default: true },
      ],
      ...("minimized" in card ? { minimized: true } : {}),
    });
    tasks.capture.recordCardRaised("export", {
      cardId: card.id,
      kind: "decision",
      title: card.title,
    });
    if ("end" in card) {
      cards.resolve(card.id, card.end);
      tasks.capture.recordCardResolved("export", {
        cardId: card.id,
        title: card.title,
        action: card.end,
      });
    }
  }
  db.close();
}

const liveCards = (page: Page) => page.evaluate(() => window.infinitary.cards.list());

test.describe("a panel opens a task's cards as the task does", () => {
  let launched: LaunchedApp;

  test.beforeEach(async () => {
    const userDataDir = scratchDir("infinitary-e2e-panel-open-card-");
    seedHistory(userDataDir);
    seedPersonalWorkspace(userDataDir, FIXTURE, PANEL);
    launched = await launchApp({ userDataDir, withMockProvider: true });
    await resizeWindow(launched.app, launched.page, { width: 1600, height: 900 });
  });

  test.afterEach(async () => {
    await launched.close();
  });

  test("opens open, put-aside, answered, closed and same-titled cards from the rail and from its card", async () => {
    test.setTimeout(120_000);
    const { page } = launched;
    const rail = panelBody(page, PANEL).locator("[data-fixture-card-history]");
    const row = (id: string) => rail.locator(`[data-history-card="${id}"]`);
    const past = (id: string) => page.locator(`${SHOWN_ENTRY} [data-past-card="${id}"]`);

    await test.step("each row names its own card and that card's state from the task's record", async () => {
      // The app may raise a card of its own beside the seeded four; each row is found by its card.
      await expect(row("card-decide")).toHaveAttribute("data-history-state", "open", {
        timeout: 30_000,
      });
      await expect(row("card-aside")).toHaveAttribute("data-history-state", "put aside");
      await expect(row("card-chosen")).toHaveAttribute("data-history-state", "closed");
      await expect(row("card-withdrawn")).toHaveAttribute("data-history-state", "closed");
    });

    await test.step("a call made without the captain's click opens nothing", async () => {
      // A script's click carries no user activation, so the panel's openCard call reaches the real gate and is refused.
      const shownBefore = await page.locator(SHOWN_ENTRY).getAttribute("data-stage-entry-id");
      await row("card-chosen").dispatchEvent("click");
      await expect(rail.locator("[data-history-said]")).toHaveText("card-chosen refused");
      await expect(past("card-chosen")).toHaveCount(0);
      await expect(page.locator(SHOWN_ENTRY)).toHaveAttribute(
        "data-stage-entry-id",
        shownBefore ?? "",
      );
    });

    await test.step("an answered card opens as its read-only past card, with the choice marked", async () => {
      // e2e-frame-actions: native -- This journey proves a real pointer in the panel opens the card.
      await row("card-chosen").click();
      await expect(past("card-chosen")).toBeVisible();
      await expect(
        shownEntry(page).locator('[data-past-action="approve"][data-past-chosen]'),
      ).toHaveCount(1);
      await regionShot(shownEntry(page), test.info().outputPath("rail-answered-card.png"));
      await regionShot(
        page.locator(`[data-side-panel="${PANEL}"]`),
        test.info().outputPath("rail-panel.png"),
      );
    });

    await test.step("a closed card of the same title as an open one opens as itself", async () => {
      // e2e-frame-actions: native -- This journey proves a real pointer in the panel opens the card.
      await row("card-withdrawn").click();
      await expect(past("card-withdrawn")).toBeVisible();
      await expect(past("card-chosen")).toHaveCount(0);
    });

    await test.step("an open card comes forward where it is", async () => {
      // e2e-frame-actions: native -- This journey proves a real pointer in the panel opens the card.
      await row("card-decide").click();
      await expect(page.locator(SHOWN_ENTRY)).toHaveAttribute("data-stage-entry-id", "card-decide");
      await regionShot(shownEntry(page), test.info().outputPath("rail-open-card.png"));
    });

    await test.step("a card put aside comes back and is shown", async () => {
      expect((await liveCards(page)).find((card) => card.id === "card-aside")?.minimized).toBe(
        true,
      );
      // e2e-frame-actions: native -- This journey proves a real pointer in the panel opens the card.
      await row("card-aside").click();
      await expect(page.locator(SHOWN_ENTRY)).toHaveAttribute("data-stage-entry-id", "card-aside");
      await expect
        .poll(
          async () => (await liveCards(page)).find((card) => card.id === "card-aside")?.minimized,
        )
        .toBeUndefined();
      await expect(row("card-aside")).toHaveAttribute("data-history-state", "open");
    });

    await test.step("the panel's own card on the stack opens the same cards", async () => {
      await panelHeaderButton(page, PANEL, "all").click();
      const card = shownPanelCardBody(page, PANEL, "history");
      const cardRow = (id: string) => card.locator(`[data-history-card="${id}"]`);
      await expect(cardRow("card-chosen")).toBeVisible({ timeout: 15_000 });
      await clickInBody(cardRow("card-chosen"));
      await expect(past("card-chosen")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(past("card-chosen")).toHaveCount(0);
      await panelHeaderButton(page, PANEL, "all").click();
      await clickInBody(cardRow("card-decide"));
      await expect(page.locator(SHOWN_ENTRY)).toHaveAttribute("data-stage-entry-id", "card-decide");
    });
  });
});
