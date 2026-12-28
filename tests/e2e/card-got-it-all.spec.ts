import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { readSavedData } from "./savedData";
import { cardReply, shownCard, shownEntry } from "./stack";
import { commandSearch, pressWindowKey, runFromSearch } from "./windowKeys";

/**
 * Issue #3258, "Clear many waiting note cards at once": one press takes Got
 * it on every waiting note, the ones put aside included, and leaves what
 * still needs the person: a decision, a saved answer's Done and a note with
 * unsent words. Signal: the saved cards and task states, read back after the
 * press and after a restart. Hidden Electron with the mock provider; no
 * sign-in or real data.
 */

const MERGED = [
  "The search index update is merged",
  "The rate limit fix is merged",
  "The new setup guide is merged",
  "The payments page is merged",
  "The export speedup is merged",
  "The sign-in wording is merged",
] as const;
const ASIDE = ["The nightly backup ran", "The docs links are checked"] as const;
const DECISION = "Which payment methods should the first release take?";
const ANSWER = "Search answers in 90 ms on the largest project";
const DRAFTED = "The settings page is merged";
const WORDS = "Does this cover the narrow window too?";

function seed(userDataDir: string): void {
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const cards = new CardStore(db);
  const all = [DECISION, ...MERGED, DRAFTED, ANSWER, ...ASIDE];
  all.forEach((title, index) => {
    const taskId = `work-${index}`;
    const worktreeDir = join(userDataDir, taskId);
    const branch = `fm/${taskId}`;
    execFileSync("git", ["-C", repoDir, "worktree", "add", "-b", branch, worktreeDir], {
      stdio: "pipe",
    });
    seedTask(tasks, {
      id: taskId,
      title,
      status: "idle",
      repoDir,
      worktreeDir,
      branch,
      ...(title === ANSWER
        ? { shape: { kind: "research", kind_source: "classifier:test", deliverable: "answer" } }
        : {}),
    });
    cards.upsert({
      // A crewmate's own card carries its task's id; only such a card can be its saved answer.
      id: `card-${taskId}-report`,
      title,
      body: `<p>${title}.</p>`,
      author: "crewmate",
      meta: "crewmate",
      taskId,
      priority: 20,
      status: "ready",
      ...(title === ANSWER ? { answering: true } : {}),
      ...((ASIDE as readonly string[]).includes(title) ? { minimized: true } : {}),
      actions:
        title === DECISION
          ? [
              { id: "cards", label: "Cards only", default: true },
              { id: "both", label: "Cards and bank transfer" },
            ]
          : [],
      createdAt: Date.now() - (all.length - index) * 60_000,
    });
  });
  db.close();
}

const list = (page: Page) => page.locator("[data-card-list-resting]");
const rows = (page: Page) => list(page).getByRole("option");
const gotItAll = (page: Page) => list(page).locator("[data-card-list-got-it-all]");
const openList = (page: Page) =>
  page.locator('[data-card-view-switch] [data-card-view="list"] button').click();
const openTitles = (page: Page) =>
  page.evaluate(async () =>
    (await window.infinitary.cards.list()).map((card) => card.title).toSorted(),
  );

// biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature.
test("one press takes Got it on every waiting note and leaves what still needs an answer", async ({}) => {
  const userDataDir = scratchDir("infinitary-got-it-all-");
  seed(userDataDir);
  const first = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page } = first;
    await expect(shownCard(page, DECISION)).toBeVisible();
    await openList(page);
    await expect(rows(page)).toHaveCount(MERGED.length + 3);

    await test.step("a note with unsent words leaves the count", async () => {
      await expect(gotItAll(page)).toHaveText(
        m.uiCardGotItAll({ count: MERGED.length + ASIDE.length + 1 }),
      );
      await rows(page).filter({ hasText: DRAFTED }).click();
      await expect(shownCard(page, DRAFTED)).toBeVisible();
      // Playwright types into whatever holds the focus, which a card opened from the list takes a moment after it shows.
      await expect(shownEntry(page)).toBeFocused();
      await cardReply(page).field.fill(WORDS);
      await expect(cardReply(page).field).toHaveValue(WORDS);
      // The field keeps its own Escape (docs/renderer.md, "The list view").
      await openList(page);
      await expect(list(page)).toBeVisible();
      await expect(gotItAll(page)).toHaveText(
        m.uiCardGotItAll({ count: MERGED.length + ASIDE.length }),
      );
    });

    await test.step("one press closes the counted notes, the ones put aside included", async () => {
      await gotItAll(page).click();
      await expect.poll(() => openTitles(page)).toEqual([ANSWER, DRAFTED, DECISION].toSorted());
      await expect(rows(page)).toHaveCount(3);
      await expect(list(page).locator("[data-card-list-aside]")).toHaveCount(0);
      // Nothing is left for the button to do, so it goes.
      await expect(gotItAll(page)).toHaveCount(0);
    });
  } finally {
    await first.close();
  }

  await test.step("the notes stay on their tasks' records as Got it, and no task closed", async () => {
    const kept = readSavedData(userDataDir, (db) => {
      const cards = new CardStore(db);
      const tasks = new TaskStore(db);
      return [...MERGED, ...ASIDE, ANSWER].map((title) => {
        const task = tasks.list().find((row) => row.title === title);
        const read = task ? cards.closedByCaptain(task.id).map((card) => card.title) : [];
        return { title, status: task?.status, read };
      });
    });
    expect(kept).toEqual([
      ...[...MERGED, ...ASIDE].map((title) => ({ title, status: "active", read: [title] })),
      { title: ANSWER, status: "active", read: [] },
    ]);
  });

  const second = await launchApp({ userDataDir, withMockProvider: true });
  try {
    await expect
      .poll(() => openTitles(second.page))
      .toEqual([ANSWER, DRAFTED, DECISION].toSorted());
  } finally {
    await second.close();
  }
});

// The issue's own steps: every card put aside, then the pile cleared at once.
// biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature.
test("with every card put aside, the same action runs from command search", async ({}) => {
  const userDataDir = scratchDir("infinitary-got-it-all-aside-");
  seed(userDataDir);
  const { app, page, close } = await launchApp({ userDataDir, withMockProvider: true });
  try {
    await expect(shownCard(page, DECISION)).toBeVisible();
    await runFromSearch(app, page, "cards.minimize-all");
    await expect(page.locator("[data-card-layer]")).toHaveCount(0);

    await runFromSearch(app, page, "cards.got-it-all");
    await expect.poll(() => openTitles(page)).toEqual([ANSWER, DECISION].toSorted());

    // With no note left the command says why it cannot run.
    await pressWindowKey(app, "k", ["meta"]);
    const search = commandSearch(page);
    await expect(search.field).toBeFocused();
    await search.field.fill(m.commandCardsGotItAll());
    const row = search.row("cards.got-it-all");
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row).toContainText(m.refuseNoNoteIsWaiting());
    await page.keyboard.press("Escape");
  } finally {
    await close();
  }
});
