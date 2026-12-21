import { expect, type Locator, test } from "@playwright/test";
import { taskChatCardId } from "../../src/core/orchestrator/taskChat";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { RECORD_NEXT_LABELS } from "../../src/shared/recordBar";
import type { TaskBoard } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { providerMessages } from "./providerRequest";
import {
  dockFrameElement,
  expandDock,
  expectRecordBody,
  nowFrame,
  nowRowGroup,
  pressRow,
  recordBar,
  recordBarButton,
  recordCard,
} from "./rails";
import {
  BACKLOG_CHAT_ANSWER,
  BACKLOG_CHAT_QUESTION,
  BACKLOG_CHAT_TASK,
  backlogChat,
} from "./scenarios/backlogChat";
import { cardReply, cardThread, shownCard } from "./stack";
import { focusOn, runFromSearch } from "./windowKeys";

/**
 * A backlog task's Chat, against the built app (issue #1298; docs/card-threads.md,
 * "Chat about a backlog task"). The ask: "Other cards already have a Chat
 * button, so find how they do it and give the backlog task's window the
 * same button. The chat should stay with the task, so its crewmate can read
 * it once the task starts. The task must stay in the backlog: chatting must
 * not start it."
 *
 * 1. The record of a task in the backlog offers Chat at the right edge,
 *    after Start, as a card offers it after its default.
 * 2. Chat, run by name from command search as a keyboard user runs it,
 *    brings the task's chat card forward with the caret in its field; the
 *    captain's words reach the first mate, whose answer lands in the card's
 *    thread.
 * 3. The task is still in the backlog, never started, and its record still
 *    offers Start and Chat.
 * 4. Start begins its crewmate, whose brief carries the chat; the chat card
 *    comes down and its thread stays with the task (the captain's ruling on
 *    the review).
 */

const TASK_ID = "bc-chart";
const GOAL = `${BACKLOG_CHAT_TASK} before the spring tides.`;
const CHAT_CARD = taskChatCardId(TASK_ID);

let launched: LaunchedApp;
let key: string;

test.beforeAll(async () => {
  const userDataDir = scratchDir("infinitary-backlog-chat-");
  const db = openDatabase(userDataDir);
  const yesterday = Date.now() - 86_400_000;
  const tasks = new TaskService({ db, strict: true, now: () => yesterday });
  seedTask(tasks, {
    id: TASK_ID,
    title: BACKLOG_CHAT_TASK,
    intent: { goal: GOAL, userWords: GOAL },
    startPolicy: "on-request",
    status: "queued",
    createdAt: yesterday,
  });
  db.close();
  launched = await launchApp({ userDataDir, withMockProvider: true, scenarios: [backlogChat] });
  const board: TaskBoard = await launched.page.evaluate(() => window.infinitary.tasks.board());
  key = board.tasks.find((task) => task.id === TASK_ID)?.key as string;
  await expandDock(launched.page, "now");
  const backlog = nowFrame(launched.page).locator('[data-now-group-header="backlog"]');
  await expect(backlog).toHaveAttribute("aria-expanded", "false", { timeout: 30_000 });
  // Chromium drops native clicks into a hidden window's sandboxed frames.
  await backlog.evaluate((el) => (el as HTMLElement).click());
  await expect(backlog).toHaveAttribute("aria-expanded", "true");
});

test.afterAll(async () => {
  await launched.close();
});

async function openRecord(): Promise<void> {
  await pressRow(launched.page, key);
  await expect(recordCard(launched.page)).toHaveAttribute("data-task-record", TASK_ID);
  await expectRecordBody(launched.page);
}

/**
 * Opens the record with the panel API's Open record, as the task board's
 * menu does: once the task has its chat card, a row press brings that card
 * forward first, as it does for any task with a card.
 */
async function openRecordFromPanel(): Promise<void> {
  const { page } = launched;
  // A card brought forward can fold the rails; their tab shows them again.
  const showPanels = page.locator("[data-rail-tab]");
  if ((await showPanels.count()) > 0) {
    await showPanels.first().click();
    await expect(showPanels).toHaveCount(0);
  }
  await expandDock(page, "now");
  await focusOn(dockFrameElement(page, "now"));
  await nowFrame(page)
    .locator("body")
    .evaluate(
      (_body, id) =>
        (
          window as unknown as { inf: { action: (id: string, value: unknown) => Promise<unknown> } }
        ).inf.action("point.openRecord", { taskId: id }),
      TASK_ID,
    );
  await expect(recordCard(page)).toHaveAttribute("data-task-record", TASK_ID);
  await expectRecordBody(page);
}

const chatButton = (): Locator => recordBar(launched.page).locator("[data-record-chat]");

async function slotOrder(): Promise<string[]> {
  return recordBar(launched.page)
    .locator("[data-record-slot]")
    .evaluateAll((slots) => slots.map((slot) => slot.getAttribute("data-record-slot") ?? ""));
}

test("Chat on a backlog task opens its chat, keeps the task in the backlog, and its crewmate reads the chat once started", async () => {
  const { page } = launched;
  await openRecord();

  // 1. Chat at the right edge, after Start.
  await expect(chatButton()).toHaveAccessibleName(m.cardChat());
  await expect(recordBarButton(page, "next")).toHaveAccessibleName(RECORD_NEXT_LABELS.start);
  expect(await slotOrder()).toEqual(["end", "next", "chat"]);

  // 2. The chat card comes forward with the caret in its field.
  await runFromSearch(launched.app, page, "task.chat");
  await expect(shownCard(page, m.cardTaskChatTitle({ title: BACKLOG_CHAT_TASK }))).toBeVisible({
    timeout: 30_000,
  });
  const field = cardReply(page).field;
  await expect(field).toBeFocused({ timeout: 30_000 });
  await field.pressSequentially(BACKLOG_CHAT_QUESTION);
  await field.press("Enter");
  await expect(cardThread(page, CHAT_CARD).getByText(BACKLOG_CHAT_ANSWER)).toBeVisible({
    timeout: 30_000,
  });
  const thread = await page.evaluate((id) => window.infinitary.cards.thread(id), CHAT_CARD);
  expect(thread.messages.map((message) => [message.who, message.text])).toEqual([
    ["captain", BACKLOG_CHAT_QUESTION],
    ["firstmate", BACKLOG_CHAT_ANSWER],
  ]);

  // 3. Chatting started nothing: the task is in the backlog, never started.
  const after = await page.evaluate((id) => window.infinitary.tasks.detail(id), TASK_ID);
  expect(after).toMatchObject({ status: "open", startPolicy: "on-request" });
  expect(after.startedAt ?? null).toBeNull();
  expect(after.events.some((event) => event.kind === "dispatched")).toBe(false);
  expect(await nowRowGroup(page, key)).toBe("backlog");

  // 4. Start, from the record, begins the crewmate with the chat in its brief.
  await openRecordFromPanel();
  await expect(chatButton()).toBeVisible();
  await recordBarButton(page, "next").click();
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) => window.infinitary.tasks.detail(id).then((task) => task.status),
          TASK_ID,
        ),
      { timeout: 30_000 },
    )
    .toBe("active");
  // The thread's two lines, oldest first, under the chat card's id.
  const lines = `- captain: ${BACKLOG_CHAT_QUESTION}\n- firstmate: ${BACKLOG_CHAT_ANSWER}`;
  await expect
    .poll(
      () =>
        (launched.mockProvider?.requestBodies() ?? [])
          .flatMap((body) => providerMessages(body).map((message) => message.text))
          .some((text) => text.includes(CHAT_CARD) && text.includes(lines)),
      { timeout: 30_000 },
    )
    .toBe(true);
  // The chat card came down at Start; its thread stays with the task.
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.infinitary.cards.list())).some(
          (card) => card.id === CHAT_CARD,
        ),
      { timeout: 30_000 },
    )
    .toBe(false);
  const kept = await page.evaluate((id) => window.infinitary.cards.thread(id), CHAT_CARD);
  expect(kept.messages.map((message) => [message.who, message.text])).toEqual([
    ["captain", BACKLOG_CHAT_QUESTION],
    ["firstmate", BACKLOG_CHAT_ANSWER],
  ]);
  // A started task's record no longer offers Chat: its crewmate answers on its own cards.
  await openRecordFromPanel();
  await expect(recordBar(page)).toHaveAttribute("data-record-end", "stop-task", {
    timeout: 30_000,
  });
  await expect(chatButton()).toHaveCount(0);
});
