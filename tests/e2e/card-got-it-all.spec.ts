import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { RiskDeclaration } from "../../src/shared/cards";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { readSavedData } from "./savedData";
import { cardReply, shownCard, shownEntry } from "./stack";
import { commandSearch, pressWindowKey, runFromSearch } from "./windowKeys";

/**
 * Issue #3258, "Clear many waiting note cards at once": one press takes Got
 * it on every note about work that already merged, the ones put aside
 * included, and leaves every other card: a decision, a saved answer's Done, a
 * note about work that did not merge, and merged notes with a thread or
 * unsent words. The press waits 4 seconds under one Undo, which brings every
 * note back. Signal: the saved cards and task states, read back after the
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
/** The first one's merge kept its task open, so its story note tells of the merge. */
const ASIDE = ["The avatar cache fix is merged", "The first-run tour is merged"] as const;
const KEPT_OPEN = ASIDE[0];
const DECISION = "Which payment methods should the first release take?";
const ANSWER = "Search answers in 90 ms on the largest project";
const OTHER = "The nightly backup ran";
const TALKED = "The invoice footer is merged";
const DRAFTED = "The settings page is merged";
const WORDS = "Does this cover the narrow window too?";
const STAY = [ANSWER, DRAFTED, DECISION, OTHER, TALKED].toSorted();
const CLOSED: readonly string[] = [...MERGED, ASIDE[1], TALKED, DRAFTED];

const RISK: RiskDeclaration = {
  blast: { level: "low", why: "The avatar cache alone" },
  behavior: { level: "low", why: "Shows a new picture at once" },
  undo: { level: "low", why: "A revert restores the old cache" },
  evidence: { level: "medium", why: "The cache test" },
  sensitivity: { level: "low", why: "No sign-in or personal data" },
  novelty: { level: "low", why: "Edits the existing cache" },
  deps: { level: "low", why: "Nothing added" },
};

function seed(userDataDir: string): void {
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const cards = new CardStore(db);
  const all = [DECISION, ...MERGED, DRAFTED, OTHER, TALKED, ANSWER, ...ASIDE];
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
      ...(title === KEPT_OPEN ? { risk: { declared: RISK } } : {}),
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
    if (title === KEPT_OPEN || CLOSED.includes(title))
      seedDelivery(tasks, taskId, { ci: "merged", ciAt: Date.now() });
    if (CLOSED.includes(title))
      tasks.close(taskId, { status: "done", reason: "merged", actor: "host" });
    if (title === TALKED)
      cards.appendMessage({
        cardId: `card-${taskId}-report`,
        who: "crewmate",
        text: "Old invoices keep their footer.",
      });
  });
  db.close();
}

const list = (page: Page) => page.locator("[data-card-list-resting]");
const rows = (page: Page) => list(page).getByRole("option");
const gotItAll = (page: Page) => list(page).locator("[data-card-list-got-it-all]");
const openList = (page: Page) =>
  page.locator('[data-card-view-switch] [data-card-view="list"] button').click();
const undo = (page: Page) => page.locator("[data-card-undo]");
/** Lets a wait that was ended run past its 4 seconds, by the window's own clock. */
const pastTheWait = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 4_500)));
const openTitles = (page: Page) =>
  page.evaluate(async () =>
    (await window.infinitary.cards.list()).map((card) => card.title).toSorted(),
  );
const asideTitles = (page: Page) =>
  page.evaluate(async () =>
    (await window.infinitary.cards.list())
      .filter((card) => card.minimized)
      .map((card) => card.title)
      .toSorted(),
  );

// biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature.
test("one press takes Got it on every merge note and leaves every other card", async ({}) => {
  const userDataDir = scratchDir("infinitary-got-it-all-");
  seed(userDataDir);
  const first = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page } = first;
    await expect(shownCard(page, DECISION)).toBeVisible();
    await openList(page);
    await expect(rows(page)).toHaveCount(MERGED.length + STAY.length);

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

    await test.step("one Undo takes the whole press back, and nothing was sent", async () => {
      const all = m.uiCardGotItAll({ count: MERGED.length + ASIDE.length });
      const before = await openTitles(page);
      await gotItAll(page).click();
      await expect(rows(page)).toHaveCount(STAY.length);
      await expect(list(page).locator("[data-card-list-aside]")).toHaveCount(0);
      await expect(undo(page)).toHaveCount(1);
      await expect(undo(page)).toHaveAccessibleName(m.phoneCardsSwipeUndoChoice({ choice: all }));
      expect(await openTitles(page)).toEqual(before);
      await undo(page).click();
      await expect(rows(page)).toHaveCount(MERGED.length + STAY.length);
      await expect(list(page).locator("[data-card-list-aside]")).toHaveCount(1);
      await expect(gotItAll(page)).toHaveText(all);
      await expect(undo(page)).toHaveCount(0);
      await pastTheWait(page);
      expect(await openTitles(page)).toEqual(before);
    });

    await test.step("one press closes the counted notes, the ones put aside included", async () => {
      await gotItAll(page).click();
      await expect.poll(() => openTitles(page)).toEqual(STAY);
      await expect(rows(page)).toHaveCount(STAY.length);
      await expect(list(page).locator("[data-card-list-aside]")).toHaveCount(0);
      // Nothing is left for the button to do, so it goes.
      await expect(gotItAll(page)).toHaveCount(0);
    });
  } finally {
    await first.close();
  }

  await test.step("the notes stay on their tasks' records as Got it, and the press closed no task", async () => {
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
      ...[...MERGED, ...ASIDE].map((title) => ({
        title,
        status: title === KEPT_OPEN ? "active" : "done",
        read: [title],
      })),
      { title: ANSWER, status: "active", read: [] },
    ]);
  });

  const second = await launchApp({ userDataDir, withMockProvider: true });
  try {
    await expect.poll(() => openTitles(second.page)).toEqual(STAY);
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

    await test.step("Undo stands alone over the empty stage and puts every note aside again", async () => {
      const before = await openTitles(page);
      await runFromSearch(app, page, "cards.got-it-all");
      const alone = page.locator("[data-card-undo-alone] [data-card-undo]");
      await expect(alone).toBeVisible();
      await expect(alone).toHaveAccessibleName(
        m.phoneCardsSwipeUndoChoice({
          choice: m.uiCardGotItAll({ count: MERGED.length + ASIDE.length + 1 }),
        }),
      );
      expect(await openTitles(page)).toEqual(before);
      await alone.click();
      await expect(undo(page)).toHaveCount(0);
      await pastTheWait(page);
      await expect(page.locator("[data-card-layer]")).toHaveCount(0);
      expect(await asideTitles(page)).toEqual(before);
    });

    // The same press again, left alone: it takes every note Undo brought back.
    await runFromSearch(app, page, "cards.got-it-all");
    await expect.poll(() => openTitles(page)).toEqual([ANSWER, DECISION, OTHER, TALKED].toSorted());

    // With no merge note left the command says why it cannot run.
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
