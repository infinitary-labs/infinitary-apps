import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { closingNoteTitle } from "../../src/core/orchestrator/settleWords";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { pressPointer } from "./layout";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  CLOSE_FEEDBACK,
  CLOSE_HELD,
  CLOSE_MALFORMED,
  CLOSE_RELEASED,
  CLOSE_UNSAFE_ADDRESS,
  closingNoteLink,
  FEEDBACK_SENTENCE,
  FEEDBACK_URL,
  REJECTED_ADDRESS_SENTENCE,
} from "./scenarios/closingNoteLink";
import { expectNoCard, showCard, shownCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

// The approved closing-note plan: a fresh note opens only the page the first mate declared.
test("a finished closing note keeps and opens its explicitly declared reference", async () => {
  const userDataDir = scratchDir("closing-link-");
  const db = openDatabase(userDataDir);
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
  db.close();
  let app: LaunchedApp = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
    gpuBenchmarking: true,
  });
  const title = closingNoteTitle(task.key, "finished");
  try {
    await waitForFirstmateIdle(app.page, 30_000);
    await promptInput(app.page).fill(CLOSE_FEEDBACK);
    await pressKey(promptInput(app.page), "Enter");
    await expect
      .poll(() => app.page.evaluate(() => window.infinitary.tasks.detail("feedback")), {
        timeout: 30_000,
      })
      .toMatchObject({ status: "done", closedReason: "finished" });
    await expect(shownCard(app.page, title)).toBeVisible();
    const body = cardBody(app.page, title);
    await expect(body.locator("body")).toContainText(FEEDBACK_SENTENCE);
    const link = body.getByRole("link", { name: "#491" });
    await expect(link).toHaveAttribute("href", FEEDBACK_URL);
    const saved = readSavedData(userDataDir, (data) =>
      (
        data
          .prepare("SELECT data_json FROM task_events WHERE task_id = ? ORDER BY at, id")
          .all("feedback") as { data_json: string | null }[]
      )
        .map((row) => (row.data_json ? JSON.parse(row.data_json) : {}))
        .find((row) => row.closingSentence === FEEDBACK_SENTENCE),
    );
    expect(saved).toMatchObject({
      closingSentence: FEEDBACK_SENTENCE,
      closingLinks: [{ label: "#491", url: FEEDBACK_URL }],
      completionEvidence: `Published at ${FEEDBACK_URL}`,
    });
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
    await app.page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await app.page.keyboard.press("Enter");
    await expect.poll(opened).toEqual([FEEDBACK_URL, FEEDBACK_URL]);
    expect(await app.page.evaluate(() => window.infinitary.cards.list())).toHaveLength(1);
    const { homeDir } = app;
    await app.close();
    app = await launchApp({
      userDataDir,
      homeDir,
      withMockProvider: true,
      scenarios: [closingNoteLink],
    });
    await showCard(app.page, title);
    await expect(cardBody(app.page, title).getByRole("link", { name: "#491" })).toHaveAttribute(
      "href",
      FEEDBACK_URL,
    );
    await runFromSearch(app.app, app.page, "cards.done");
    await expectNoCard(app.page, title);
  } finally {
    await app.close();
  }
});

test("a held closing note restores the declared reference when the earlier task closes", async () => {
  const userDataDir = scratchDir("closing-link-held-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  // Each crewmate began its work: a seeded row with no working copy or conversation
  // is a start a quit cut short, which the launch returns to the queue.
  const begun = (id: string) => {
    const worktreeDir = join(userDataDir, "worktrees", id);
    mkdirSync(worktreeDir, { recursive: true });
    return worktreeDir;
  };
  const old = seedTask(tasks, {
    id: "old-feedback",
    title: "Earlier feedback report",
    status: "idle",
    worktreeDir: begun("old-feedback"),
    outcome: "The replacement carries on the report.",
  });
  const carrier = seedTask(tasks, {
    id: "feedback",
    title: "Feedback report",
    status: "idle",
    worktreeDir: begun("feedback"),
    outcome: `Published at ${FEEDBACK_URL}`,
  });
  tasks.capture.openAsk({ id: "feedback-ask", text: "Publish the feedback report" });
  tasks.capture.attachAsk("feedback-ask", old.id, "tool:spawn_crewmate");
  tasks.capture.attachAsk("feedback-ask", carrier.id, "tool:spawn_crewmate");
  tasks.capture.closeAsk("feedback-ask", "closed");
  db.close();
  let app = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
  });
  try {
    await waitForFirstmateIdle(app.page, 30_000);
    await promptInput(app.page).fill(CLOSE_HELD);
    await pressKey(promptInput(app.page), "Enter");
    const title = closingNoteTitle(carrier.key, "finished");
    await expect
      .poll(() => app.page.evaluate(() => window.infinitary.tasks.detail("old-feedback")), {
        timeout: 30_000,
      })
      .toMatchObject({ status: "done", closedReason: "superseded" });
    await expect(shownCard(app.page, title)).toBeVisible();
    await expect(cardBody(app.page, title).getByRole("link", { name: "#491" })).toHaveAttribute(
      "href",
      FEEDBACK_URL,
    );
    expect(await app.page.evaluate(() => window.infinitary.cards.list())).toHaveLength(1);
    const saved = readSavedData(userDataDir, (data) =>
      (
        data
          .prepare("SELECT data_json FROM task_events WHERE task_id = ? ORDER BY at, id")
          .all("feedback") as { data_json: string | null }[]
      )
        .map((row) => (row.data_json ? JSON.parse(row.data_json) : {}))
        .find((row) => row.closingSentence === FEEDBACK_SENTENCE),
    );
    expect(saved).toMatchObject({
      completionEvidence: `Published at ${FEEDBACK_URL}`,
      closingLinks: [{ label: "#491", url: FEEDBACK_URL }],
    });
    const { homeDir } = app;
    await app.close();
    app = await launchApp({
      userDataDir,
      homeDir,
      withMockProvider: true,
      scenarios: [closingNoteLink],
    });
    await showCard(app.page, title);
    await expect(cardBody(app.page, title).getByRole("link", { name: "#491" })).toHaveAttribute(
      "href",
      FEEDBACK_URL,
    );
    await runFromSearch(app.app, app.page, "cards.done");
    await expectNoCard(app.page, title);
  } finally {
    await app.close();
  }
});

test("a malformed reference does not prevent the task closing", async () => {
  const userDataDir = scratchDir("closing-link-malformed-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const task = seedTask(tasks, {
    id: "feedback",
    title: "Feedback report",
    status: "idle",
    outcome: `Published at ${FEEDBACK_URL}`,
  });
  tasks.capture.openAsk({ id: "feedback-ask", text: "Publish the feedback report" });
  tasks.capture.attachAsk("feedback-ask", task.id, "tool:spawn_crewmate");
  tasks.capture.closeAsk("feedback-ask", "closed");
  db.close();
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
  });
  try {
    await waitForFirstmateIdle(app.page, 30_000);
    await promptInput(app.page).fill(CLOSE_MALFORMED);
    await pressKey(promptInput(app.page), "Enter");
    await expect
      .poll(() => app.page.evaluate(() => window.infinitary.tasks.detail("feedback")), {
        timeout: 30_000,
      })
      .toMatchObject({ status: "done", closedReason: "finished" });
    const title = closingNoteTitle(task.key, "finished");
    await expect(shownCard(app.page, title)).toBeVisible();
    const body = cardBody(app.page, title);
    await expect(body.locator("body")).toContainText(FEEDBACK_SENTENCE);
    await expect(body.getByRole("link")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("a rejected address stays plain in the rendered closing note", async () => {
  const userDataDir = scratchDir("closing-link-rejected-address-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const task = seedTask(tasks, {
    id: "feedback",
    title: "Feedback report",
    status: "idle",
    outcome: `Published at ${FEEDBACK_URL}`,
  });
  tasks.capture.openAsk({ id: "feedback-ask", text: "Publish the feedback report" });
  tasks.capture.attachAsk("feedback-ask", task.id, "tool:spawn_crewmate");
  tasks.capture.closeAsk("feedback-ask", "closed");
  db.close();
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
  });
  try {
    await waitForFirstmateIdle(app.page, 30_000);
    await promptInput(app.page).fill(CLOSE_UNSAFE_ADDRESS);
    await pressKey(promptInput(app.page), "Enter");
    const title = closingNoteTitle(task.key, "finished");
    await expect(shownCard(app.page, title)).toBeVisible();
    const body = cardBody(app.page, title);
    await expect(body.locator("body")).toHaveText(REJECTED_ADDRESS_SENTENCE);
    await expect(body.getByRole("link")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("a released unasked task keeps its evidence and displays the declared reference", async () => {
  const userDataDir = scratchDir("closing-link-released-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const task = seedTask(tasks, {
    id: "feedback",
    title: "Feedback report",
    status: "idle",
    outcome: `Published at ${FEEDBACK_URL}`,
  });
  db.close();
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [closingNoteLink],
  });
  try {
    await waitForFirstmateIdle(app.page, 30_000);
    await promptInput(app.page).fill(CLOSE_RELEASED);
    await pressKey(promptInput(app.page), "Enter");
    await expect
      .poll(() => app.page.evaluate(() => window.infinitary.tasks.detail("feedback")), {
        timeout: 30_000,
      })
      .toMatchObject({ status: "done", closedReason: "released" });
    const title = closingNoteTitle(task.key, "released");
    await expect(shownCard(app.page, title)).toBeVisible();
    await expect(cardBody(app.page, title).getByRole("link", { name: "#491" })).toHaveAttribute(
      "href",
      FEEDBACK_URL,
    );
    const saved = readSavedData(userDataDir, (data) =>
      (
        data
          .prepare("SELECT data_json FROM task_events WHERE task_id = ? ORDER BY at, id")
          .all("feedback") as { data_json: string | null }[]
      )
        .map((row) => (row.data_json ? JSON.parse(row.data_json) : {}))
        .find((row) => row.closingSentence === FEEDBACK_SENTENCE),
    );
    expect(saved).toMatchObject({
      releaseEvidence: `Published at ${FEEDBACK_URL}`,
      closingLinks: [{ label: "#491", url: FEEDBACK_URL }],
    });
    expect(await app.page.evaluate(() => window.infinitary.cards.list())).toHaveLength(1);
  } finally {
    await app.close();
  }
});
