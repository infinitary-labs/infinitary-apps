import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { shownCard } from "./stack";
import { pressWindowKey } from "./windowKeys";

// The ask, through the window's own controls: bring cards put aside back from a
// visible button in the list, one at a time and all at once.

type Seed = {
  readonly task: string;
  readonly title: string;
  /** The task's priority: 0 is urgent, 3 is low. */
  readonly priority: number;
  /** Minutes before launch the card arrived. */
  readonly ago: number;
  readonly note?: true;
  readonly aside?: true;
};

const PAYMENTS = "Which payment methods should the first release take?";
const RATE = "Ship the rate limit fix today?";
const GUIDE = "Approve the outline for the setup guide";
const SPEED = "Publish the search speed measurements?";
const DOCS = "The docs site is updated";
const COLORS = "Keep the old color names for one release?";
const IMAGES = "Images load in half the time";

const OPEN: readonly Seed[] = [
  { task: "Write the setup guide", title: GUIDE, priority: 2, ago: 300 },
  { task: "Plan the payments work", title: PAYMENTS, priority: 0, ago: 45 },
  { task: "Fix the rate limit on search", title: RATE, priority: 1, ago: 180 },
  { task: "Measure search speed", title: SPEED, priority: 3, ago: 12 },
  { task: "Update the docs site", title: DOCS, priority: 2, ago: 90, note: true },
];
const AWAY: readonly Seed[] = [
  { task: "Tidy the color tokens", title: COLORS, priority: 2, ago: 240, aside: true },
  {
    task: "Try a faster image format",
    title: IMAGES,
    priority: 3,
    ago: 140,
    note: true,
    aside: true,
  },
];

const URGENT_FIRST = [PAYMENTS, RATE, GUIDE, SPEED, DOCS];

function seed(userDataDir: string, seeds: readonly Seed[]): void {
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const cards = new CardStore(db);
  const now = Date.now();
  for (const [index, row] of seeds.entries()) {
    const task = seedTask(tasks, { id: `task-${index}`, title: row.task, status: "idle" });
    tasks.updateFields(task.id, { priority: row.priority }, "host");
    cards.upsert({
      id: `card-${index}`,
      title: row.title,
      body: `<p>${row.title}</p>`,
      author: "crewmate",
      meta: "crewmate",
      taskId: task.id,
      // A crewmate card with buttons is 30, a note 15 (`cardPriority`, cardEmit.ts).
      priority: row.note ? 15 : 30,
      status: "ready",
      actions: row.note
        ? []
        : [
            { id: "yes", label: "Approve", default: true },
            { id: "no", label: "Not now" },
          ],
      createdAt: now - row.ago * 60_000,
      ...(row.aside ? { minimized: true as const } : {}),
    });
  }
  db.close();
}

const list = (page: Page) => page.locator("[data-card-list-resting]");
const titles = (page: Page) => list(page).locator('[role="option"] [data-list-row-title]');
const litTitle = (page: Page) =>
  list(page).locator('[role="option"][aria-selected="true"] [data-list-row-title]');
const listSwitch = (page: Page) =>
  page.locator('[data-card-view-switch] [data-card-view="list"] button');
const fold = (page: Page) => list(page).locator("[data-card-list-aside]");
const litView = (page: Page) => page.locator("[data-card-view-switch] [data-lit]");

/** How many cards the core itself holds put aside. */
const asideAtCore = (page: Page) =>
  page.evaluate(
    async () => (await window.infinitary.cards.list()).filter((card) => card.minimized).length,
  );

// biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature.
test("cards put aside come back from the buttons in the list", async ({}) => {
  const EVERY = [PAYMENTS, RATE, GUIDE, COLORS, SPEED, DOCS, IMAGES];
  const userDataDir = scratchDir("infinitary-cards-back-");
  seed(userDataDir, [...OPEN, ...AWAY]);
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    await expect(shownCard(page, PAYMENTS)).toBeVisible();
    await listSwitch(page).click();
    await expect(titles(page)).toHaveText(URGENT_FIRST);

    await test.step("a row's Bring back returns that card to its place, and the list stays", async () => {
      const back = fold(page).getByRole("button", { name: m.uiCardBringBack(), exact: true });
      // By keys alone: Tab from the rows to the fold, past Bring all back and the first row.
      await expect(list(page).getByRole("listbox")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        fold(page).getByRole("button", { name: m.uiCardListAside({ count: 2 }) }),
      ).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(back).toHaveCount(2);
      for (let stop = 0; stop < 5; stop++) await page.keyboard.press("Tab");
      await expect(back.nth(1)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(titles(page)).toHaveText([PAYMENTS, RATE, GUIDE, COLORS, SPEED, DOCS]);
      await expect(litTitle(page)).toHaveText(PAYMENTS);
      await expect(
        fold(page).getByRole("button", { name: m.uiCardListAside({ count: 1 }) }),
      ).toBeVisible();
      await expect.poll(() => asideAtCore(page)).toBe(1);

      // The next card's button took the keyboard.
      await expect(back).toBeFocused();
      await back.click();
      await expect(titles(page)).toHaveText(EVERY);
      await expect(fold(page)).toHaveCount(0);
    });

    await test.step("Bring all back returns every card from the fold's line while the fold is closed", async () => {
      await pressWindowKey(app, "m", ["meta", "shift"]);
      await expect(titles(page)).toHaveCount(6);
      await pressWindowKey(app, "m", ["meta", "shift"]);
      await expect(titles(page)).toHaveCount(5);
      const line = fold(page).getByRole("button", { name: m.uiCardListAside({ count: 2 }) });
      await expect(list(page).getByRole("listbox")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(line).toBeFocused();
      // The fold opened above, and the list keeps it open for the cards put aside next.
      await expect(line).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Enter");
      await expect(line).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Tab");
      await expect(fold(page).getByRole("button", { name: m.uiCardBringAllBack() })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(titles(page)).toHaveText(EVERY);
      // The first two rows were put aside, so the third is the one being read, and stays so.
      await expect(litTitle(page)).toHaveText(GUIDE);
      await expect(fold(page)).toHaveCount(0);
      await expect.poll(() => asideAtCore(page)).toBe(0);
    });

    await test.step("the view key still goes from the list to the stack and back", async () => {
      await expect(litView(page)).toHaveAttribute("data-card-view", "list");
      await pressWindowKey(app, "u", ["meta", "shift"]);
      await expect(litView(page)).toHaveAttribute("data-card-view", "stack");
      await expect(list(page)).toHaveCount(0);
      await expect(shownCard(page, GUIDE)).toBeVisible();
      await pressWindowKey(app, "u", ["meta", "shift"]);
      await expect(litView(page)).toHaveAttribute("data-card-view", "list");
      await expect(titles(page)).toHaveText(EVERY);
    });

    await test.step("the key still puts every card aside and brings them back", async () => {
      await pressWindowKey(app, "m", ["meta", "alt", "shift"]);
      await expect(list(page)).toHaveCount(0);
      await expect.poll(() => asideAtCore(page)).toBe(7);
      await pressWindowKey(app, "m", ["meta", "alt", "shift"]);
      await expect(titles(page)).toHaveText(EVERY);
      await expect.poll(() => asideAtCore(page)).toBe(0);
    });
  } finally {
    await launched.close();
  }
});
