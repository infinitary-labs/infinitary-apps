import { type Card, mergeEffectOf, requestWriteEffectOf, settleEffectOf } from "@shared/cards";
import { VALIDATION_GAPS_FIELD, type ValidationPermission } from "@shared/liveValidation";
import type { EmittedCardInput } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import { recordValidation as checkValidationTransition } from "../tasks/liveValidation";
import { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";

/** A card's binding to recorded validation requests (`emit_card.validation_request`). */
export type ValidationBinding = { request: string; action: string; gaps?: string[] };

export function validationRequestsOf(binding: { request: string; gaps?: string[] }): string[] {
  return [binding.request, ...(binding.gaps ?? [])];
}

/** The task's recorded requests a binding names, in its order; refused when one is not on that task. */
export function validationPermissionsOf(
  task: Pick<TaskRecord, "delivery"> | undefined,
  requestIds: readonly string[],
): ValidationPermission[] {
  return requestIds.map((requestId) => {
    const permission = task?.delivery?.liveValidation?.permissions.find(
      (item) => item.request.id === requestId,
    );
    if (!permission) throw new Error("That validation request is not on this task.");
    return permission;
  });
}

/**
 * The shape a validation question keeps, whoever shows it: it never also
 * merges, settles or sends a write, its approval is an ordinary action, and
 * a checklist names distinct gaps with no author script or field beside
 * the captain's ticks (INF-1824).
 */
export function refuseValidationBinding(
  card: { actions: readonly Pick<Card["actions"][number], "id" | "effect">[]; body: string },
  binding: ValidationBinding,
  permissions: readonly ValidationPermission[],
): void {
  if (
    card.actions.some((action) => {
      const typed = action as Parameters<typeof mergeEffectOf>[0];
      return (
        mergeEffectOf(typed) !== undefined ||
        settleEffectOf(typed) !== undefined ||
        requestWriteEffectOf(typed) !== undefined
      );
    })
  )
    throw new Error(
      "A validation question cannot also merge or send another write; keep those separate.",
    );
  if (!card.actions.some((action) => action.id === binding.action && !action.effect))
    throw new Error(
      "The validation approval must be an ordinary decision action, not a merge or another effect.",
    );
  const requests = validationRequestsOf(binding);
  if (requests.length <= 1) return;
  if (
    new Set(requests).size !== requests.length ||
    requests.some(
      (id) => permissions.find((item) => item.request.id === id)?.request.kind !== "gap",
    )
  )
    throw new Error(
      "A checklist names distinct gap requests of one version; ask about a check approval or an effect on its own card.",
    );
  if (/<script\b/i.test(card.body) || card.body.includes(VALIDATION_GAPS_FIELD))
    throw new Error(
      "A gap checklist card carries no script and no field of its own; the app draws the checklist.",
    );
}

/** What a validation question's approval covers, drawn by the host from the task's record after the lint (FI3-1571). */
export function validationRequestStrip(
  permissions: readonly ValidationPermission[],
  approvalLabel: string,
): string {
  const permission = permissions[0] as ValidationPermission;
  const request = permission.request;
  const lasting =
    "This version and every later one, until that check runs and fails or leaves the list of checks. It records no live pass and merges nothing.";
  const gapDetails = (gap: ValidationPermission) => {
    if (gap.request.kind !== "gap") return "";
    const list = (items: string[]) =>
      `<ul>${items.map((item) => `<li>${escapeCardText(item)}</li>`).join("")}</ul>`;
    return [
      "<details><summary>The recorded gap</summary><dl>",
      `<dt>Version</dt><dd class="inf-mono">${escapeCardText(gap.request.head.slice(0, 7))}</dd>`,
      `<dt>Missing</dt><dd>${escapeCardText(gap.request.missingCapability)}</dd>`,
      `<dt>Why it cannot run</dt><dd>${escapeCardText(gap.request.reason)}</dd>`,
      `<dt>Tried instead</dt><dd>${list(gap.request.alternatives.map((item) => `${item.attempted}: ${item.result}`))}</dd>`,
      `<dt>Ways to close it</dt><dd>${list(gap.request.remedies)}</dd>`,
      "</dl></details>",
    ].join("");
  };
  if (permissions.length > 1) {
    // INF-1824: one checklist for a version's gaps. Rows start unticked;
    // the click accepts exactly the ticked rows and keeps the rest held.
    // Its rows are one required question (INF-4497 finding 3), so the
    // card holds its main button until a row is ticked. The frame bridge
    // runs Check all: a script here would make the card a playable
    // preview, whose questions no key steps through.
    return [
      '<section class="inf-call inf-call-gap" data-inf-call="gap">',
      `<fieldset data-inf-options-only><legend>${escapeCardText(approvalLabel)} lets the ticked checks go ahead without live proof and keeps the rest held</legend>`,
      '<label><input type="checkbox" data-inf-check-all> Check all</label>',
      ...permissions.map(
        (gap) =>
          `<div><label><input type="checkbox" name="${VALIDATION_GAPS_FIELD}" value="${escapeCardText(gap.request.id)}" required> ${escapeCardText(gap.scenario.action)}</label>${gapDetails(gap)}</div>`,
      ),
      "</fieldset>",
      `<p class="inf-muted">${lasting}</p>`,
      "</section>",
    ].join("");
  }
  if (request.kind === "gap") {
    return [
      '<section class="inf-call inf-call-gap" data-inf-call="gap">',
      `<div class="inf-call-k">${escapeCardText(approvalLabel)} lets this go ahead without live proof of</div>`,
      `<div class="inf-call-line" data-inf-call-line>${escapeCardText(permission.scenario.action)}</div>`,
      `<p class="inf-muted">${lasting}</p>`,
      gapDetails(permission),
      "</section>",
    ].join("");
  }
  if (request.kind === "check") {
    // INF-1824: the approval is kept on the check by its id, for the
    // resources and cost per run the check declares.
    const entries: [string, string][] = [
      ["Check", permission.scenario.action],
      ["What it uses", permission.scenario.resources ?? ""],
      ["Cost of one run", permission.scenario.cost ?? ""],
    ];
    return `<section class="inf-panel"><h3>Check approval</h3><dl>${entries.map(([name, value]) => `<dt>${escapeCardText(name)}</dt><dd>${escapeCardText(value)}</dd>`).join("")}</dl><p>${escapeCardText(approvalLabel)} covers every later run of this check in this task, after fixes and on later versions, while each run uses only these and costs no more than this. It grants no merge permission.</p></section>`;
  }
  const entries: [string, string][] = [
    ["Version", request.head.slice(0, 7)],
    ["Scenario", permission.scenario.action],
  ];
  entries.push(
    ["Action", request.action],
    ["Destination", request.destination],
    ["Who can see it", request.audience],
    ["Purpose", request.purpose],
    ["Lasting effects", request.lastingEffects],
    ["Cleanup", request.cleanup],
    ["Access", request.access],
  );
  const exact = request.forgeWrite
    ? `<details><summary>Exact request</summary><pre>${escapeCardText(`${request.forgeWrite.host} ${request.forgeWrite.method} ${request.forgeWrite.path}\nBody SHA-256: ${request.forgeWrite.bodyDigest ?? "No body"}`)}</pre></details>`
    : "";
  return `<section class="inf-panel"><h3>Validation action</h3><dl>${entries.map(([name, value]) => `<dt>${escapeCardText(name)}</dt><dd>${escapeCardText(value)}</dd>`).join("")}</dl>${exact}<p>This choice grants no merge permission and covers only this action.</p></section>`;
}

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
    throw new Error(
      "Card refused: a validation question names the task whose gaps it accepts. Pass task_id with validation_request.",
    );
  const taskId = card.taskId;
  const task = tasks.get(taskId);
  if (!task || TaskService.isClosed(task))
    throw new Error("Card refused: that task is closed, so no gap of its waits on the captain.");
  const permissions = validationPermissionsOf(task, validationRequestsOf(binding));
  if (permissions.some((permission) => permission.request.kind !== "gap"))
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
