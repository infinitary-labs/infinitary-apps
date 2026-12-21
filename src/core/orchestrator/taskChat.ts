import { type Card, type CardMessage, cardMessageText } from "@shared/cards";
import { cardWordsMark, englishOf, said, saidMark } from "@shared/i18n/said";
import { takesBacklogChat } from "@shared/recordChat";
import { assignedToFirstmate } from "@shared/routingPolicy";
import { withoutFirstmateHint } from "../overflow";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { HostCardInput } from "./hostCards";

/**
 * A backlog task's chat (docs/card-threads.md, "Chat about a backlog task"):
 * the record's Chat raises this note, whose thread the first mate answers.
 * The task stays where it is: the note asks nothing and starts nothing, and
 * its crewmate reads the thread in its brief once the task starts. This owns
 * the card's id and words; `HostOps.chatFromRecord` raises it.
 */

/** The card's id: one chat per task, so pressing Chat again reopens the same thread. */
export function taskChatCardId(taskId: string): string {
  return `card-task-chat-${taskId}`;
}

/** Whether a task waits in the backlog for a chat, by the one rule (`takesBacklogChat`), read from its record. */
export function waitsForBacklogChat(tasks: TaskService, record: TaskRecord): boolean {
  return takesBacklogChat({
    ...record,
    withFirstmate: assignedToFirstmate(record),
    hasParts: (tasks.childCounts([record.id]).get(record.id)?.total ?? 0) > 0,
    starting: tasks.starts.startAttemptOf(record.id) !== undefined,
  });
}

/** Whether a card is a task's chat. */
export function isTaskChatCard(card: Pick<Card, "id" | "taskId">): boolean {
  return card.taskId !== undefined && card.id === taskChatCardId(card.taskId);
}

/**
 * The note as the host raises it (`HostCardStack.raiseHostCard` with
 * `note`): no choices, since chatting decides nothing; the captain's words
 * go to the first mate. Its words are the catalog's, marked so each view
 * words it in its own language; the task's key and title stay as written.
 */
export function taskChatCard(task: TaskRecord): HostCardInput {
  const key = task.key || task.id;
  const title = said("cardTaskChatTitle", { title: task.title });
  return {
    id: taskChatCardId(task.id),
    taskId: task.id,
    title: englishOf(title),
    meta: "",
    body: [
      `<p>${saidMark(said("cardTaskChatStays", { key }))}</p>`,
      `<p>${saidMark(said("cardTaskChatCrewmate"))}</p>`,
      cardWordsMark([title]),
    ].join(""),
    answeredBy: "firstmate",
    actions: [],
  };
}

/**
 * The chat's thread as the task's crewmate reads it, oldest first: each
 * line that says something, by who said it. Empty when nobody wrote.
 */
export function taskChatLines(
  messages: readonly CardMessage[],
): { who: CardMessage["who"]; text: string }[] {
  return messages
    .map((message) => ({
      who: message.who,
      text: withoutFirstmateHint(cardMessageText(message)).trim(),
    }))
    .filter((line) => line.text.length > 0);
}
