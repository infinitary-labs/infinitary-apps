import { MERGE_HOLD_REFUSAL } from "@shared/plainProblem";
import { appTool } from "../axi/appToolWords";
import type { ForgeChange } from "../forge";
import type { MergeAuthorization, TaskDelivery } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { standingAuthorization } from "./mergeAuthorization";

/**
 * A draft the person asked for (docs/forge.md, "A draft the person asked
 * for"): the one owner of who may mark it ready or merge it. Only the
 * captain's own click does, never autonomy, a direction, their recorded
 * words or accepted proof.
 */
export function clickedForAskedDraft(
  approval: Pick<MergeAuthorization, "issuer" | "fromWords"> | undefined,
): boolean {
  return approval?.issuer === "captain" && !approval.fromWords;
}

/** Why a merge under the approval `approval` may not touch this task's pull request, if it may not. */
export function askedDraftHold(
  delivery: TaskDelivery | null | undefined,
  approval: string | undefined,
): string | undefined {
  if (!delivery?.draftAsked) return undefined;
  const top = standingAuthorization(delivery);
  const running = [...(top ? [top, ...(top.queued ?? [])] : [])].find(
    (item) => approval !== undefined && item.id === approval,
  );
  return clickedForAskedDraft(running) ? undefined : askedDraftHoldWords();
}

/** What ends the hold, in every refusal of it (i18n-exempt: served to agents in English). */
export const ASKED_DRAFT_WAY =
  "Only the captain's click on its current merge card passes it; neither words nor an override do.";

export function askedDraftHoldWords(): string {
  // i18n-exempt: served to agents in English
  return `${MERGE_HOLD_REFUSAL.draftAsked}. ${ASKED_DRAFT_WAY}`;
}

/**
 * Whether the task's pull request may still be open, by the newest reading of
 * it. An opening whose answer was lost kept only the draft's number, and a
 * change that moved on to its pushed branch names that branch in its place.
 * While another pull request is selected, the reading is that one's; a draft
 * opened on the task's renamed branch is selected and still its own.
 */
function mayBeOpen(delivery: TaskDelivery, repoId: string | null | undefined): boolean {
  const selected = delivery.checkTarget;
  if (
    selected &&
    (selected.number !== delivery.reviewDraft?.number ||
      (selected.repoId !== undefined && selected.repoId !== repoId))
  )
    return true;
  if (!selected && delivery.prNumber === undefined)
    return delivery.reviewDraft !== undefined && delivery.changeLabel === undefined;
  return delivery.ci !== "no-pr" && delivery.ci !== "merged";
}

/**
 * Keep what the crewmate said of drafts, before anything opens, so a later
 * call that leaves it out still opens a draft. A draft opened early for its
 * live proof becomes one the click marks ready. Taking it back holds only
 * while nothing is open: the words answered say when it was not taken back.
 */
export function noteDraftAsk(
  tasks: TaskService,
  taskId: string,
  draft: boolean | undefined,
): string | undefined {
  if (draft === undefined) return undefined;
  const record = tasks.get(taskId);
  const delivery = record?.delivery;
  if (!draft) {
    if (!delivery?.draftAsked) return undefined;
    if (mayBeOpen(delivery, record?.repoId))
      // i18n-exempt: served to the crewmate in the opening's answer
      return `The draft choice stays: the pull request is open, and only the captain's merge click ends it. If it closed or merged, read it with ${appTool("check_change")} and take the choice back again.`;
    tasks.delivery.recordChangeEvidence(taskId, { draftAsked: undefined });
    return undefined;
  }
  const early = delivery?.liveValidation?.permissions.some(
    (item) => item.request.kind === "effect" && item.request.prerequisitePublication,
  );
  const number = delivery?.prNumber;
  const adopts =
    early &&
    number !== undefined &&
    !delivery?.checkTarget &&
    !delivery?.reviewDraft &&
    delivery?.validationReadiness?.state !== "ready";
  tasks.delivery.recordChangeEvidence(taskId, {
    draftAsked: true,
    ...(adopts ? { reviewDraft: { number, draft: true } } : {}),
  });
  return undefined;
}

/** How a change stands for its reviewers, as both commands that open one say it. */
export function readinessWords(
  delivery: TaskDelivery | null | undefined,
  change: Pick<ForgeChange, "number" | "draft">,
  opened: boolean,
): string {
  if (change.number === undefined) return "";
  const asked = delivery?.draftAsked === true;
  const kept = delivery?.reviewDraft?.number === change.number ? delivery.reviewDraft : undefined;
  if (change.draft) {
    const unread = kept?.rulesUnread
      ? // i18n-exempt: served to the crewmate in the opening's answer
        ` The rules of the branch it goes into could not be read (${kept.rulesUnread}), so it is a draft rather than ready.`
      : "";
    // i18n-exempt: served to the crewmate in the opening's answer
    const ends = asked
      ? "only the captain's merge click marks it ready"
      : kept
        ? "its approved merge marks it ready"
        : undefined;
    // i18n-exempt: served to the crewmate in the opening's answer
    return `It ${opened ? "opened as" : "is"} a draft${ends ? `; ${ends}` : ""}.${unread}`;
  }
  // i18n-exempt: served to the crewmate in the opening's answer
  const ready = `It ${opened ? "opened" : "is"} ready for review, so its host may already have asked reviewers.`;
  if (asked && kept?.sent)
    // i18n-exempt: served to the crewmate in the opening's answer
    return "It is ready for review: its approved merge marked it ready. Only the captain's merge click merges it.";
  return asked
    ? // i18n-exempt: served to the crewmate in the opening's answer
      `${ready} The draft choice cannot undo that; report it. Only the captain's merge click merges it.`
    : ready;
}

/** What the answer adds when the host refused or lost an opening sent as a draft. */
export function draftRefusedWords(asked: boolean, rulesUnread: string | undefined): string {
  if (asked)
    // i18n-exempt: served to the crewmate in the opening's answer
    return "It opens only as a draft because the person asked for drafts only: never open it ready instead. Report it as a blocker when the host refuses drafts here; after any other failure, call again.";
  return rulesUnread
    ? // i18n-exempt: served to the crewmate in the opening's answer
      `It opens only as a draft because the rules of the branch it goes into could not be read (${rulesUnread}). Call again once they can be, or report it: turning off Merges need a review in Settings, Projects opens the project's pull requests ready without reading them.`
    : "";
}

/** Where a draft cannot be kept for the click, so nothing opens (i18n-exempt: served to the crewmate). */
export const ASKED_DRAFT_STOPS = {
  contribution:
    "Nothing was opened: the person asked for drafts only, and a contribution to a project upstream has no merge click here that could mark a draft ready. Report it and ask how they want it opened.",
  branch:
    "Nothing was opened: the person asked for drafts only, and the app keeps a draft for their click only on this task's own branch of its own project. Open it from the task's branch, or report it.",
} as const;

/** What a batched change's answer adds (i18n-exempt: served to the crewmate). */
export const ASKED_DRAFT_IN_BATCH =
  "The person asked for drafts only: this change opens no pull request of its own to be a draft, and it joins a batch only on the captain's merge click, whatever the project's autonomy.";
