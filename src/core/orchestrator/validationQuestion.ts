import type { Card } from "@shared/cards";
import type { EmittedCardInput } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import { recordValidation as checkValidationTransition } from "../tasks/liveValidation";
import { TaskService } from "../tasks/taskService";
import {
  refuseValidationBinding,
  validationPermissionsOf,
  validationRequestStrip,
  validationRequestsOf,
} from "./crewmateCards";

/**
 * INF-11899 part G: a first mate card bound to one task's recorded gap
 * requests (`emit_card.validation_request` beside `task_id`). It keeps the
 * builder's gap card's shape and checks, and the host draws the same
 * checklist, so the captain's click records the exceptions on that task as
 * the builder's own card does (`CardActions`). A check approval or an
 * effect stays on its builder's card: its consent rests on facts only the
 * builder's turn holds.
 */
export function firstmateGapQuestion(
  tasks: Pick<TaskService, "get" | "delivery">,
  card: EmittedCardInput,
  now: number,
): { body: string; record: (cardId: string, offer: Card | undefined) => void } | undefined {
  const binding = card.validationDecision;
  if (!binding) return undefined;
  if (!card.taskId)
    // i18n-exempt: the refusal is served to the first mate's model
    throw new Error(
      "Card refused: a validation question names the task whose gaps it accepts. Pass task_id with validation_request.",
    );
  const taskId = card.taskId;
  const task = tasks.get(taskId);
  if (!task || TaskService.isClosed(task))
    // i18n-exempt: the refusal is served to the first mate's model
    throw new Error("Card refused: that task is closed, so no gap of its waits on the captain.");
  const permissions = validationPermissionsOf(task, validationRequestsOf(binding));
  if (permissions.some((permission) => permission.request.kind !== "gap"))
    // i18n-exempt: the refusal is served to the first mate's model
    throw new Error(
      "Card refused: your card binds only a task's recorded gap requests. A check approval or a validation effect is asked on its builder's own card.",
    );
  refuseValidationBinding(card, binding, permissions);
  const head = task.delivery?.validationHead ?? permissions[0]?.request.head ?? "";
  // Refused here, before the card goes up, as the builder's card is.
  let state = task.delivery?.liveValidation;
  for (const permission of permissions)
    state = checkValidationTransition(
      state,
      {
        kind: "decision",
        request: permission.request.id,
        card: card.id ?? "pending",
        action: binding.action,
      },
      { head, deviceId: task.deviceId ?? null, at: now, decision: { offer: "pending" } },
    );
  const label = card.actions.find((action) => action.id === binding.action)?.label;
  return {
    body: `${card.body}${validationRequestStrip(permissions, label ?? binding.action)}`,
    record: (cardId, offer) => {
      if (!offer?.offerId) throw new Error("The validation decision has no kept offer.");
      for (const permission of permissions)
        tasks.delivery.recordLiveValidation(
          taskId,
          {
            kind: "decision",
            request: permission.request.id,
            card: cardId,
            action: binding.action,
          },
          {
            head,
            decision: {
              offer: offer.offerId,
              ...(offer.lifecycleId ? { lifecycle: offer.lifecycleId } : {}),
            },
          },
        );
    },
  };
}

/**
 * INF-11899 part G: an override's proof hold records no live-validation
 * gap, and words on a card bound to nothing accept none, so an override
 * naming the proof hold names the one route that does, with the task's
 * gap requests still waiting on the captain.
 */
export function gapAcceptanceRoute(task: Pick<TaskRecord, "id" | "key" | "delivery">): string {
  const waiting = (task.delivery?.liveValidation?.permissions ?? [])
    .filter((item) => item.request.kind === "gap" && item.state === "requested")
    .map((item) => item.request.id);
  const handle = task.key || task.id;
  // i18n-exempt: served only to the first mate in update_task's answer
  return ` An override records no live-validation gap. To accept ${handle}'s proof gaps, show your card with task_id ${task.id} and validation_request naming its recorded gap requests (one as request, the rest in gaps); the captain's click there records the ticked exceptions, as its builder's gap card does.${waiting.length ? ` Its gap requests waiting now: ${waiting.join(", ")}.` : ` It has no gap request waiting now: its builder records an inconclusive run and a gap request first.`}`;
}
