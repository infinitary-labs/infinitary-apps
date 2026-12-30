/**
 * What the glance lists (docs/glance.md, "One shape"), read by the glance, the phone's widget push and the
 * window's own keyboard list of the same: the open cards in the stack's order, and the tasks working now,
 * the most recently written first.
 */
import { type Card, onStage } from "./cards";
import { workingLightOf } from "./nowPanel";
import { GLANCE_CARD_LIMIT, GLANCE_TASK_LIMIT } from "./phonePush";
import type { TaskView } from "./tasks";

export function listedCards<
  T extends Pick<Card, "awaiting" | "sentBackAt" | "minimized" | "ended" | "actions">,
>(cards: readonly T[]): T[] {
  return cards
    .filter((card) => onStage(card) && !card.minimized && card.ended === undefined)
    .slice(0, GLANCE_CARD_LIMIT);
}

export function listedTasks(tasks: readonly TaskView[]): TaskView[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => workingLightOf(task) === "now")
    .sort((a, b) => b.task.updatedAt - a.task.updatedAt || a.index - b.index)
    .slice(0, GLANCE_TASK_LIMIT)
    .map(({ task }) => task);
}
