import { z } from "zod";
import * as m from "./i18n/messages.generated.ts";
import type { RecordBarInput } from "./recordBar";
import { taskStatusOf } from "./taskPresentation";
import { isUnstartedWork } from "./tasks";

/**
 * The task record's Chat (docs/card-threads.md, "Chat about a backlog
 * task"): on work that has not started, it opens the task's chat card,
 * whose thread the first mate answers and the task's crewmate reads once
 * it starts. Pressing it never starts the task.
 */

/** Whether a record offers Chat: open work never started, and no start underway. */
export function recordOffersChat(task: RecordBarInput): boolean {
  return isUnstartedWork(task) && taskStatusOf(task).mark !== "starting";
}

/** What the host answers a press: the chat card to show, or why there is none. */
export const recordChatResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), cardId: z.string() }),
  z.object({ ok: z.literal(false), text: z.string() }),
]);
export type RecordChatResult = z.infer<typeof recordChatResultSchema>;

/** The host's refusal for a task that is not here. */
export function chatMissingRefusal(key: string): string {
  return m.recordChatMissing({ key });
}

/** The host's refusal for a task already closed. */
export function chatClosedRefusal(key: string): string {
  return m.recordChatClosed({ key });
}

/** The host's refusal for work that started: its crewmate is reached from its own record. */
export function chatStartedRefusal(key: string): string {
  return m.recordChatStarted({ key });
}

/** The host's refusal for a task that is not crew work, such as a decision. */
export function chatNotWorkRefusal(key: string): string {
  return m.recordChatNotWork({ key });
}
