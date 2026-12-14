import {
  type Card,
  type CardObservation,
  mergeEffectOf,
  requestWriteEffectOf,
  settleEffectOf,
} from "@shared/cards";
import {
  changedShownCheck,
  type LiveValidation,
  sameScenario,
  standingGap,
  VALIDATION_GAPS_FIELD,
  type ValidationPermission,
} from "@shared/liveValidation";
import { resolveFirstmateCardId } from "../pi/cardTool";
import type { EmittedCardInput } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import {
  recordValidation as checkValidationTransition,
  validationEffectClearance,
} from "../tasks/liveValidation";
import { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";

/** A card's binding to recorded validation requests (`emit_card.validation_request`). */
export type ValidationBinding = { request: string; action: string; gaps?: string[] };

/**
 * The card a validation question goes up as: its id once shown, when it
 * revises one, and whether a card on the stack still offers an action.
 */
export type ShownQuestion = {
  id: string | undefined;
  /**
   * Whether the card is still up asking with its bound action on the very
   * offer the request was bound to: a card the author revised shows a new
   * question, and the ask left on the offer it replaced lives on no card.
   */
  asks: (cardId: string, action: string, offer: string) => boolean;
  /** Whether a card is the asker's own, which it may revise or close. */
  owns: (cardId: string) => boolean;
};

/**
 * Whether a card on the stack still offers an action on an offer: the
 * displayed offer answers - that is what the captain sees and clicks - and a
 * saved revision that is not shown yet keeps its ask reserved until it is
 * shown or written again, so a question in the stage's waiting room is not
 * asked twice (`docs/card-evidence.md`, the shown version).
 */
export function stackAsks(cards: {
  get(id: string): Card | undefined;
  shown(id: string): Card | undefined;
}): ShownQuestion["asks"] {
  return (cardId, action, offer) => {
    const asksOn = (card: Card | undefined) =>
      card?.offerId === offer && (card.actions.some((item) => item.id === action) ?? false);
    return asksOn(cards.shown(cardId)) || asksOn(cards.get(cardId));
  };
}

/**
 * The tasks whose offers a card may hold: its shown revision and its saved
 * revision can carry different tasks - a reply-held card shows one task's
 * offer while its saved revision asks another task's live question - so the
 * authoring guard judges each offer against its own task, never one owner.
 */
export function heldAskOwners(
  cards: {
    shown(id: string): { taskId?: string } | undefined;
    get(id: string): { taskId?: string } | undefined;
  },
  cardId: string,
): string[] {
  return [...new Set([cards.shown(cardId)?.taskId, cards.get(cardId)?.taskId])].filter(
    (id): id is string => id !== undefined,
  );
}

export function validationRequestsOf(binding: { request: string; gaps?: string[] }): string[] {
  return [binding.request, ...(binding.gaps ?? [])];
}

/**
 * The request rows the shown offer carries: the checkbox rows the host drew
 * for a checklist (`validationRequestStrip`), which author markup cannot
 * carry - a card body naming the gaps field is refused at the bind - so
 * these rows are a host fact even on an offer saved before decisions
 * recorded them. Undefined for an offer that showed no checklist.
 */
export function shownValidationRows(body: string): string[] | undefined {
  const rows: string[] = [];
  // i18n-exempt: a pattern read by the regex engine, never shown to anyone
  for (const row of body.matchAll(
    new RegExp(`name="${VALIDATION_GAPS_FIELD}" value="([^"]+)"`, "g"),
  ))
    rows.push(row[1]!);
  const unique = [...new Set(rows)];
  return unique.length ? unique : undefined;
}

/**
 * The offer a host retirement note replaced on a now-closed card's own
 * history, starting from the offer the captain's closing interaction named:
 * Got it records the note that was displayed, even while a newer question
 * waits saved behind it, so the newest stored offer is not what the captain
 * dismissed. A retirement is the host storing the note (`basis: "put"`) with
 * the buttons of the question it just preceded taken off, and only these
 * structural facts decide it: the closing row's body grows measured picture
 * sizes that the stored offers never carry (`CardStore.past`), so a note's
 * shown words are no key to what it retired (`renewingValidationQuestion`).
 */
export function retiredQuestionOffer(observations: readonly CardObservation[]): string | undefined {
  const closing = observations.findLast((entry) => entry.kind === "action" && entry.payload.closes);
  if (!closing || closing.offerId === null) return undefined;
  const dismissed = closing.offerId;
  const offers = observations.flatMap((entry) =>
    entry.kind === "offer" && entry.lifecycleId === closing.lifecycleId ? [entry] : [],
  );
  const at = offers.findIndex((offer) => offer.id === dismissed);
  if (at < 1) return undefined;
  const note = offers[at]!;
  const question = offers[at - 1]!;
  if (note.payload.basis !== "put" || note.payload.actions.length > 0) return undefined;
  if (question.payload.actions.length === 0) return undefined;
  return question.id;
}

/**
 * Whether the click door would still take a yes on this offer's ask: the
 * same refusals `decideValidation` makes before recording one, so an ask
 * the click could never land - a moved effect version, a scenario that
 * moved, a review that no longer clears its effect, a gap that no longer
 * stands - reads as replaced here too, and a replacement of it is not a
 * second live question. Nothing is approved here.
 */
function askStillAnswerable(
  state: LiveValidation,
  held: ValidationPermission,
  head: string,
): boolean {
  const scenario = state.scenarios.find((item) => item.id === held.request.scenario);
  if (!scenario) return false;
  if (
    held.request.kind === "check"
      ? changedShownCheck(held.scenario, scenario).length > 0
      : !sameScenario(held.scenario, scenario)
  )
    return false;
  if (held.request.kind === "gap") return standingGap(state, held);
  if (held.request.kind === "effect")
    return (
      held.request.head === head &&
      (held.request.preChange || !!validationEffectClearance(state, head, held.request))
    );
  return true;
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
  shown: ShownQuestion,
  /** The task's whole validation record and the version the emit is asked at. */
  task: { state: LiveValidation | undefined; head: string },
  /**
   * The records of the tasks whose offers a card can hold - the shown and
   * the saved revision may belong to different tasks: request ids are
   * task-local, so each earlier task's standing ask is a different question,
   * and answering the new one on this card would close it unheard.
   */
  previous?: readonly { state: LiveValidation; head: string }[],
): void {
  if (
    card.actions.some(
      (action) =>
        mergeEffectOf(action) !== undefined ||
        settleEffectOf(action) !== undefined ||
        requestWriteEffectOf(action) !== undefined,
    )
  )
    throw new Error(
      "A validation question cannot also merge or send another write; keep those separate.",
    );
  if (!card.actions.some((action) => action.id === binding.action && !action.effect))
    throw new Error(
      "The validation approval must be an ordinary decision action, not a merge or another effect.",
    );
  const requests = validationRequestsOf(binding);
  // A request keeps one decision binding (`recordValidation`), so binding it
  // again from another card would leave the first card's checklist live
  // while its click records nothing: the gap stays with the card asking it.
  for (const id of requests) {
    const decision = permissions.find(
      (item) => item.request.id === id && item.state === "requested",
    )?.decision;
    if (
      decision &&
      decision.card !== shown.id &&
      shown.asks(decision.card, decision.action, decision.offer)
    )
      throw new Error(
        `Card refused: ${id} is already asked on card ${decision.card}, which is still up, and the captain answers it there.${shown.owns(decision.card) ? " That card is yours: revise it, or close it and ask the gap here." : ""}`,
      );
  }
  // One live question per card (the captain's scope): a card whose shown
  // or saved offer still asks stands with that question. A revision may
  // re-ask the same requests on the same task or replace asks that answer
  // nothing any more, but a distinct question - including another task's
  // same-id request, since request ids are task-local - goes on a card of
  // its own, where answering the question on show cannot close it unheard.
  // Each offer is judged against its own task's record: a first-mate card
  // carries one task's asks and is pointed elsewhere by a later emit.
  const records: { state: LiveValidation; head: string; sameTask: boolean }[] = [];
  if (task.state) records.push({ state: task.state, head: task.head, sameTask: true });
  for (const prior of previous ?? [])
    records.push({ state: prior.state, head: prior.head, sameTask: false });
  if (shown.id) {
    for (const record of records) {
      for (const held of record.state.permissions) {
        if (
          held.state !== "requested" ||
          held.decision?.card !== shown.id ||
          !shown.asks(shown.id, held.decision.action, held.decision.offer) ||
          (record.sameTask && requests.includes(held.request.id))
        )
          continue;
        if (askStillAnswerable(record.state, held, record.head))
          throw new Error(
            record.sameTask
              ? `Card refused: this card still asks ${held.request.id}, which the captain can still answer, so a different question goes on a card of its own.`
              : `Card refused: this card still asks ${held.request.id} on the task it belongs to now, which the captain can still answer, so it cannot be pointed at another task's question. Let the captain answer it there, or close this card.`,
          );
      }
    }
  }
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
  /** The task whose recorded requests the strip asks about. */
  owner: string,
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
  // The bound requests and their owning task ride the shown body: request
  // ids are task-local, so a card re-pointed at another task asks under a
  // new offer even when every shown word repeats, and the post-write binder
  // never reads an ask from one task as another's (`CardEvidence.stamp`).
  const asked = ` data-inf-validation="task:${owner} ${permissions.map((item) => item.request.id).join(" ")}"`;
  if (permissions.length > 1) {
    // INF-1824: one checklist for a version's gaps. Rows start unticked;
    // the click accepts exactly the ticked rows and keeps the rest held.
    // Its rows are one required question (INF-4497 finding 3), so the
    // card holds its main button until a row is ticked. The frame bridge
    // runs Check all: a script here would make the card a playable
    // preview, whose questions no key steps through.
    return [
      `<section class="inf-call inf-call-gap" data-inf-call="gap"${asked}>`,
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
      `<section class="inf-call inf-call-gap" data-inf-call="gap"${asked}>`,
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
    return `<section class="inf-panel"${asked}><h3>Check approval</h3><dl>${entries.map(([name, value]) => `<dt>${escapeCardText(name)}</dt><dd>${escapeCardText(value)}</dd>`).join("")}</dl><p>${escapeCardText(approvalLabel)} covers every later run of this check in this task, after fixes and on later versions, while each run uses only these and costs no more than this. It grants no merge permission.</p></section>`;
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
  return `<section class="inf-panel"${asked}><h3>Validation action</h3><dl>${entries.map(([name, value]) => `<dt>${escapeCardText(name)}</dt><dd>${escapeCardText(value)}</dd>`).join("")}</dl>${exact}<p>This choice grants no merge permission and covers only this action.</p></section>`;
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
  asks: ShownQuestion["asks"],
  /** Which tasks the card this emit revises belongs to - its shown and its
   * saved revision may carry different tasks' offers. */
  cardOwners?: (cardId: string) => readonly string[],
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
  const cardId = card.id ? resolveFirstmateCardId(card.id) : undefined;
  let head = task.delivery?.validationHead ?? "";
  let permissions: ValidationPermission[];
  try {
    permissions = validationPermissionsOf(task, validationRequestsOf(binding));
    if (permissions.some((permission) => permission.request.kind !== "gap"))
      throw new Error(
        "Card refused: your card binds only a task's recorded gap requests. A check approval or a validation effect is asked on its builder's own card.",
      );
    refuseValidationBinding(
      card,
      binding,
      permissions,
      {
        id: cardId,
        asks,
        owns: (other) => other.startsWith("card-fm-"),
      },
      {
        state: task.delivery?.liveValidation,
        head,
      },
      // A stable card re-pointed at another task leaves its earlier tasks'
      // asks on it - the stage may still show one task's obsolete offer
      // while the saved revision holds another task's live question - so
      // read those against every task that carries an offer here, never
      // only the incoming one's.
      cardId
        ? (cardOwners?.(cardId) ?? [])
            .filter((ownerId) => ownerId !== taskId)
            .flatMap((ownerId) => {
              const owner = tasks.get(ownerId);
              return owner?.delivery?.liveValidation
                ? [
                    {
                      state: owner.delivery.liveValidation,
                      head: owner.delivery.validationHead ?? "",
                    },
                  ]
                : [];
            })
        : undefined,
    );
    head ||= permissions[0]?.request.head ?? "";
    // Refused here, before the card goes up, as the builder's card is.
    let state = task.delivery?.liveValidation;
    for (const permission of permissions)
      state = checkValidationTransition(
        state,
        {
          kind: "decision",
          request: permission.request.id,
          card: cardId ?? "pending",
          action: binding.action,
        },
        {
          head,
          deviceId: task.deviceId ?? null,
          at: now,
          decision: { offer: "pending" },
        },
      );
  } catch (error) {
    // The builder-voiced refusals name the first mate's own way forward.
    throw new Error(`${(error as Error).message}${gapRoute(task, asks)}`);
  }
  const label = card.actions.find((action) => action.id === binding.action)?.label;
  return {
    body: `${card.body}${validationRequestStrip(permissions, label ?? binding.action, taskId)}`,
    record: (shownId, offer) => {
      if (!offer?.offerId) throw new Error("The validation decision has no kept offer.");
      const asked = permissions.map((permission) => permission.request.id);
      for (const permission of permissions)
        tasks.delivery.recordLiveValidation(
          taskId,
          {
            kind: "decision",
            request: permission.request.id,
            card: shownId,
            action: binding.action,
          },
          {
            head,
            decision: {
              offer: offer.offerId,
              ...(offer.lifecycleId ? { lifecycle: offer.lifecycleId } : {}),
              // The rows this offer asks with, as the builder's binder writes
              // them: the checklist stays the offer's own, wherever its
              // bindings move later.
              rows: asked,
            },
          },
        );
    },
  };
}

/**
 * INF-11899 part G: an override's proof hold records no live-validation
 * gap, and words on a card bound to nothing accept none, so an override
 * naming the proof hold names the one route that does.
 */
export function gapAcceptanceRoute(
  task: Pick<TaskRecord, "id" | "key" | "delivery">,
  asks: ShownQuestion["asks"],
): string {
  // i18n-exempt: served only to the first mate in update_task's answer
  return ` An override records no live-validation gap.${gapRoute(task, asks)}`;
}

/**
 * The route to accept a task's gaps, naming only the gaps a card could bind
 * now: still standing, asked on no open card, by version, since one card
 * asks about the gaps of one version.
 */
function gapRoute(
  task: Pick<TaskRecord, "id" | "key" | "delivery">,
  asks: ShownQuestion["asks"],
): string {
  const state = task.delivery?.liveValidation;
  const byVersion = new Map<string, string[]>();
  const onOpenCards: string[] = [];
  for (const item of state?.permissions ?? []) {
    if (item.request.kind !== "gap" || item.state !== "requested" || !state) continue;
    if (!standingGap(state, item)) continue;
    if (item.decision && asks(item.decision.card, item.decision.action, item.decision.offer)) {
      onOpenCards.push(`${item.request.id} on ${item.decision.card}`);
      continue;
    }
    byVersion.set(item.request.head, [
      ...(byVersion.get(item.request.head) ?? []),
      item.request.id,
    ]);
  }
  const handle = task.key || task.id;
  const versions = [...byVersion].map(
    ([head, ids]) => `${ids.join(", ")} (version ${head.slice(0, 7)})`,
  );
  // i18n-exempt: served only to the first mate's model
  return ` To accept ${handle}'s proof gaps, show your card with task_id ${task.id} and validation_request naming its recorded gap requests of one version (one as request, the rest in gaps); the captain's click there records the ticked exceptions, as its builder's gap card does.${versions.length ? ` Gap requests a card can ask now: ${versions.join("; ")}.` : onOpenCards.length ? "" : " No gap request can be asked now: its builder records an inconclusive run and a gap request first."}${onOpenCards.length ? ` Already asked on a card still up, where the captain answers: ${onOpenCards.join(", ")}.` : ""}`;
}
