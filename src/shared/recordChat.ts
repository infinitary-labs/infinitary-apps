import { z } from "zod";
import * as m from "./i18n/messages.generated.ts";
import type { RecordBarInput } from "./recordBar";
import { isUnstartedWork, type TaskView } from "./tasks";

/**
 * The task record's Chat (docs/card-threads.md, "Chat about a backlog
 * task"): on work that has not started, it opens the task's chat card,
 * whose thread the first mate answers and the task's crewmate reads once
 * it starts. Pressing it never starts the task.
 */

/**
 * What says whether a task waits in the backlog for a chat, as the record
 * and the host each read it.
 */
export type BacklogChatFacts = Pick<
  TaskView,
  "kind" | "status" | "startedAt" | "activity" | "startPolicy"
> & {
  /**
   * It is assigned to the first mate, handed or not (docs/task-graph.md,
   * "A task assigned to the first mate"): no crewmate starts it to read the chat.
   */
  withFirstmate: boolean;
  /** It has parts: its parts' crewmates do its work, so none starts it to read the chat. */
  hasParts: boolean;
  /** A start is underway: it reads Starting. */
  starting: boolean;
};

/**
 * The one rule for a task's chat, which the record's Chat, the host's
 * answer to it and the first mate's guide under the chat all read: open
 * work that never started, waiting in the backlog for the captain's Start
 * of the crewmate that reads it. Work queued to start by itself and a start
 * underway are not in the backlog; a task assigned to the first mate and a
 * parent with parts start no crewmate of their own to read it.
 */
export function takesBacklogChat(task: BacklogChatFacts): boolean {
  return (
    isUnstartedWork(task) &&
    task.startPolicy === "on-request" &&
    !task.withFirstmate &&
    !task.hasParts &&
    !task.starting
  );
}

/** Whether a record offers Chat, read from the task's view. */
export function recordOffersChat(task: RecordBarInput): boolean {
  return takesBacklogChat({
    ...task,
    withFirstmate: task.firstmate !== undefined,
    hasParts: task.children.total > 0,
    starting: task.startAttempt !== undefined,
  });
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

/** The host's refusal for open work that is not waiting in the backlog, such as queued work. */
export function chatNotBacklogRefusal(key: string): string {
  return m.recordChatNotBacklog({ key });
}

/** The host's refusal for a task that is not crew work, such as a decision. */
export function chatNotWorkRefusal(key: string): string {
  return m.recordChatNotWork({ key });
}
