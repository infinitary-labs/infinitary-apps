import { expect, type Page, test } from "@playwright/test";
import { closingNoteTitle } from "../../src/core/orchestrator/settleWords";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { pressPointer } from "./layout";
import { promptInput } from "./prompt";
import {
  CLOSE_FEEDBACK,
  closingNoteLink,
  FEEDBACK_SENTENCE,
  FEEDBACK_URL,
} from "./scenarios/closingNoteLink";
import { expectNoCard, shownCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

// Issue #492: a closing sentence that names its page by full address opens that page, from a new
// closing note and from the close line on the task's own open card.

const OWN_CARD = "Feedback report ready";

/** An asked feedback task, its message ended, and on request its own answering card still up. */
function seedFeedback(userDataDir: string, ownCard: boolean): string {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const task = seedTask(tasks, {
      id: "feedback",
      title: "Feedback report",
      status: "idle",
      shape: { kind: "chore", kind_source: "test", deliverable: "answer" },
      outcome: `Published at ${FEEDBACK_URL}`,
    });
    tasks.capture.openAsk({ id: "feedback-ask", text: "Publish the feedback report" });
    tasks.capture.attachAsk("feedback-ask", task.id, "tool:spawn_crewmate");
    tasks.capture.closeAsk("feedback-ask", "closed");
    if (ownCard)
      new CardStore(db).upsert({
        id: "card-feedback",
        taskId: task.id,
        author: "crewmate",
        meta: "Feedback report",
        priority: 30,
        title: OWN_CARD,
        body: "<p>The feedback report is written.</p>",
        status: "ready",
        createdAt: Date.now(),
        actions: [],
        answering: true,
      });
    return task.key;
  } finally {
    db.close();
  }
}

/** Finishes the task through the first mate's settle_task and waits for the close. */
async function finishFeedback(app: LaunchedApp): Promise<void> {
  await waitForFirstmateIdle(app.page, 30_000);
  await promptInput(app.page).fill(CLOSE_FEEDBACK);
  await pressKey(promptInput(app.page), "Enter");
  await expect
    .poll(() => app.page.evaluate(() => window.infinitary.tasks.detail("feedback")), {
      timeout: 30_000,
    })
    .toMatchObject({ status: "done", closedReason: "finished" });
}

/** Opens the card's address link by pointer, then by Tab and Enter from the card's body. */
async function opensByPointerAndKeyboard(app: LaunchedApp, title: string): Promise<void> {
  const link = cardBody(app.page, title).getByRole("link", { name: FEEDBACK_URL, exact: true });
  await expect(link).toHaveAttribute("href", FEEDBACK_URL);
  await app.app.evaluate(({ shell }) => {
    const recorded: string[] = [];
    (globalThis as { opened?: string[] }).opened = recorded;
    shell.openExternal = async (url: string) => {
      recorded.push(url);
    };
  });
  const opened = () => app.app.evaluate(() => (globalThis as { opened?: string[] }).opened);
  await pressPointer(app.page, link);
  await expect.poll(opened).toEqual([FEEDBACK_URL]);
  await runFromSearch(app.app, app.page, "focus.card-body");
  await expect(shownEntry(app.page).locator("[data-card-body]")).toBeFocused();
  // The close line on the task's own card writes the task's key, linked, before the address.
  for (let step = 0; step < 4 && !(await link.evaluate((el) => el === document.activeElement)); step++)
    await app.page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  await app.page.keyboard.press("Enter");
  await expect.poll(opened).toEqual([FEEDBACK_URL, FEEDBACK_URL]);
}

const cardTitles = (page: Page) =>
  page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title));

test("a new closing note opens the page its sentence names by full address", async () => {
  const userDataDir = scratchDir("closing-link-");
  const key = seedFeedback(userDataDir, false);
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
    gpuBenchmarking: true,
  });
  const title = closingNoteTitle(key, "finished");
  try {
    await finishFeedback(app);
    await expect(shownCard(app.page, title)).toBeVisible();
    await expect(cardBody(app.page, title).locator("body")).toHaveText(FEEDBACK_SENTENCE);
    await opensByPointerAndKeyboard(app, title);
    expect(await cardTitles(app.page)).toEqual([title]);
    await runFromSearch(app.app, app.page, "cards.done");
    await expectNoCard(app.page, title);
  } finally {
    await app.close();
  }
});

test("the task's own open card opens the page its close line names by full address", async () => {
  const userDataDir = scratchDir("closing-link-own-card-");
  const key = seedFeedback(userDataDir, true);
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
    gpuBenchmarking: true,
  });
  try {
    await expect(shownCard(app.page, OWN_CARD)).toBeVisible();
    await finishFeedback(app);
    const body = cardBody(app.page, OWN_CARD).locator("body");
    await expect(body).toContainText(closingNoteTitle(key, "finished"));
    await expect(body).toContainText(FEEDBACK_SENTENCE);
    await expect(body).toContainText("The feedback report is written.");
    await opensByPointerAndKeyboard(app, OWN_CARD);
    expect(await cardTitles(app.page)).toEqual([OWN_CARD]);
  } finally {
    await app.close();
  }
});
