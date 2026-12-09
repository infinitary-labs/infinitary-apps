import type { ConversationRound } from "@shared/conversation";
import type { TaskBoard } from "@shared/tasks";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The captain's ask (INF task "Task keys in the conversation link"): a task
 * key in the conversation's words shows a preview of that task when rested
 * on and opens the task when pressed, as a key on a card does. Resting opens
 * the summary beside the conversation, a click opens the record in front of
 * it, and Esc comes back to the conversation; a word shaped like a key that
 * names no task stays text.
 */

test("a recorded task's key in the conversation links, rests open its summary and a click opens its record", async () => {
  const home = subscribed(await seededHome());
  const [task] = (home["inf:tasks:board"] as TaskBoard).tasks;
  if (!task) throw new Error("The seeded home's board lists no task");
  const bridge = fakeBridge(home);
  const rounds: ConversationRound[] = [
    {
      id: "r1",
      at: Date.UTC(2026, 10, 1),
      kind: "message",
      you: "Look into the harbour gauge.",
      reply: {
        text: `I started ${task.key}, which reads it. Not ZZQ-9999.`,
        eligibility: "completed",
      },
    },
  ];
  answerStack(bridge, home);
  bridge.answer("inf:conversation:thread", async () => ({ rounds, more: false }));
  await openSize();
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openConversation();
  const words = () => document.querySelector<HTMLElement>("[data-conversation-words]");
  await expect.poll(() => words()?.textContent).toContain(task.key);
  await stageAtRest();

  // The recorded key links as two parts; the key-shaped word naming no task stays text.
  expect(words()?.querySelectorAll(`[data-task-key="${task.key}"]`)).toHaveLength(1);
  expect(words()?.querySelector('[data-task-key="ZZQ-9999"]')).toBeNull();
  expect(words()?.textContent).toBe(`I started ${task.key}, which reads it. Not ZZQ-9999.`);

  // Resting on the number opens the summary outside the conversation, level with the key.
  const number = () => words()?.querySelector<HTMLElement>('[data-task-key-part="number"]') ?? null;
  const summary = () => document.querySelector(`[data-key-summary="${task.id}"]`);
  // The stage's own gap lets a summary's edge meet its card's by a pixel or two.
  const EDGE = 4;
  const clear = (a: DOMRect, b: DOMRect) =>
    a.left >= b.right - EDGE ||
    a.right <= b.left + EDGE ||
    a.top >= b.bottom - EDGE ||
    a.bottom <= b.top + EDGE;
  const rested = async (surface: () => Element | null) => {
    const key = number();
    if (!key) throw new Error("The linked key draws no number part");
    // The conversation's column slides in; the pointer rests on the key only once it holds still.
    let held = 0;
    let at = key.getBoundingClientRect().left;
    while (held < 5) {
      await new Promise((frame) => requestAnimationFrame(frame));
      const now = key.getBoundingClientRect().left;
      held = now === at ? held + 1 : 0;
      at = now;
    }
    await userEvent.hover(key);
    await expect.poll(summary, { timeout: 5000, message: "summary" }).not.toBeNull();
    // The layer spans the window; its last child is the summary panel, placed a frame after it opens.
    const outside = () => {
      const around = surface();
      const panel = summary()?.lastElementChild;
      if (!around || !panel) return false;
      const box = (panel.firstElementChild ?? panel).getBoundingClientRect();
      return box.width > 0 && clear(box, around.getBoundingClientRect());
    };
    await expect.poll(outside).toBe(true);
  };
  await rested(
    () =>
      document.querySelector("[data-conversation]")?.closest("[data-card-presentation]") ?? null,
  );
  await userEvent.unhover(number() as HTMLElement);
  await expect.poll(summary).toBeNull();

  // Side by side, the summary sits outside the conversation's column.
  await page.viewport(1920, 1040);
  await expect
    .poll(() => document.querySelector('[data-view-column="stack"]'), { message: "stack" })
    .not.toBeNull();
  await stageAtRest();
  useShellStore.getState().openConversation();
  await expect
    .poll(() => document.querySelector('[data-view-column="conversation"]'), { message: "column" })
    .not.toBeNull();
  await stageAtRest();
  await rested(() => document.querySelector('[data-view-column="conversation"]'));

  // A click opens the task's record in front of the conversation; Esc brings the conversation back.
  await userEvent.click(number() as HTMLElement);
  await expect
    .poll(() =>
      useShellStore
        .getState()
        .records.some((record) => "taskId" in record && record.taskId === task.id),
    )
    .toBe(true);
  // Esc from where the click left the keyboard closes the record, not the conversation.
  await userEvent.keyboard("{Escape}");
  await expect
    .poll(() =>
      useShellStore
        .getState()
        .records.some((record) => "taskId" in record && record.taskId === task.id),
    )
    .toBe(true);
  // Hide on the record, which Esc runs in the app: the record's body is a frame the page leaves empty,
  // so it cannot take the keyboard here.
  useShellStore.getState().closeRecord();
  await expect
    .poll(() =>
      useShellStore
        .getState()
        .records.some((record) => "taskId" in record && record.taskId === task.id),
    )
    .toBe(false);
  expect(
    document.querySelector('[data-view-column="conversation"] [data-conversation]'),
  ).not.toBeNull();
  await expect
    .poll(() =>
      document.activeElement?.closest("[data-view-column]")?.getAttribute("data-view-column"),
    )
    .toBe("conversation");
});
