import type { Card } from "@shared/cards";
import { readMergeCardOp } from "@shared/mergeCardOps";
import { TaskService } from "../tasks/taskService";
import { deferredMerge } from "./deferredMerge";

export function retireDiscardConfirmations(
  cards: Map<string, Card>,
  tasks: TaskService,
  taskIds: readonly string[] | undefined,
  stack: {
    shown(id: string): Card | undefined;
    takeDown(id: string, reason: string): void;
    showOpenCard(id: string): void;
  },
): void {
  for (const card of [...cards.values()]) {
    if (card.author !== "host" || (taskIds && card.taskId && !taskIds.includes(card.taskId)))
      continue;
    const action = card.actions
      .map((entry) => readMergeCardOp(entry.effect))
      .find((op) => op?.kind === "confirm");
    if (!action || action.kind !== "confirm") continue;
    const target = discardTarget(action.binding);
    const current = target && cards.get(target.card);
    const displayed = target && stack.shown(target.card);
    if (
      target &&
      current &&
      displayed &&
      current.offerId === displayed.offerId &&
      current.lifecycleId === displayed.lifecycleId &&
      discardBinding(displayed, target.action, tasks) === action.binding
    )
      continue;
    stack.takeDown(card.id, "superseded");
    if (
      current?.taskId &&
      !deferredMerge(current, tasks) &&
      discardBinding(current, target?.action ?? "", tasks)
    )
      stack.showOpenCard(current.id);
  }
}

export function discardBinding(
  card: Card,
  actionId: string,
  tasks: TaskService,
): string | undefined {
  if (!card.taskId || !card.lifecycleId || !card.offerId) return undefined;
  const task = tasks.get(card.taskId);
  if (!task || TaskService.isClosed(task)) return undefined;
  const delivery = task.delivery;
  return JSON.stringify({
    card: card.id,
    task: card.taskId,
    lifecycle: card.lifecycleId,
    offer: card.offerId,
    action: actionId,
    branch: task.branch,
    pr: delivery?.prNumber,
    url: delivery?.prUrl,
    head: delivery?.headSha,
    unpushed: delivery?.unpushed,
    // A local-only change records a rework commit only here (#483).
    local: delivery?.localTip?.head,
    target: delivery?.checkTarget,
    token: delivery?.discardChangeToken,
  });
}

export function discardTarget(
  arg: string | undefined,
): { card: string; action: string } | undefined {
  try {
    const value: unknown = JSON.parse(arg ?? "");
    if (!value || typeof value !== "object") return undefined;
    const target = value as { card?: unknown; action?: unknown };
    if (typeof target.card === "string" && typeof target.action === "string")
      return { card: target.card, action: target.action };
  } catch {
    return undefined;
  }
  return undefined;
}
