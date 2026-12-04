import type { Card } from "@shared/cards";
import type { TaskService } from "../tasks/taskService";

export function deferredMerge(card: Card, tasks: TaskService): boolean {
  return Boolean(
    card.taskId &&
      card.lifecycleId &&
      tasks
        .get(card.taskId)
        ?.delivery?.deferredMergeCards?.some(
          (wait) => wait.cardId === card.id && wait.lifecycleId === card.lifecycleId,
        ),
  );
}

export function deferMergeUntilCurrent(card: Card, tasks: TaskService, minimize: () => void): void {
  tasks.together(() => {
    setDeferredMerge(card, tasks, true);
    minimize();
  });
}

export function setDeferredMerge(card: Card, tasks: TaskService, waiting: boolean): void {
  if (!card.taskId || !card.lifecycleId) return;
  const task = tasks.get(card.taskId);
  if (!task) return;
  const waits = task.delivery?.deferredMergeCards ?? [];
  const others = waits.filter((wait) => wait.cardId !== card.id);
  const next = waiting ? [...others, { cardId: card.id, lifecycleId: card.lifecycleId }] : others;
  if (JSON.stringify(waits) === JSON.stringify(next)) return;
  tasks.delivery.recordChangeEvidence(card.taskId, {
    deferredMergeCards: next.length ? next : undefined,
  });
}
