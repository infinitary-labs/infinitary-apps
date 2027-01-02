import { askedDraftForBranch, contributesUpstream } from "@shared/contributions";
import type { ForgeChange } from "../forge";
import type { ChangeDeliveryOptions } from "./changeContext";

/** What open_change answers about draft, which opens an upstream contribution's new pull request as a draft. */
export const DRAFT_OPEN_WORDS = {
  // i18n-exempt: served to the crewmate in open_change's answer, never shown to a person
  contributionOnly:
    "Nothing was sent: draft applies only to a new pull request that this task's upstream contribution opens from its fork. In the task's own project, the app opens a draft when the project's merges need a review.",
  // i18n-exempt: served to the crewmate in open_change's answer, never shown to a person
  alreadyReady: (label: string) =>
    `Nothing was sent: ${label} is already open and ready for review, and draft applies only when a pull request opens. Call again without draft to update it.`,
  // i18n-exempt: served to the crewmate in open_change's answer, never shown to a person
  kept: "It is a draft, and the app never marks it ready.",
  // i18n-exempt: served to the crewmate in open_change's answer, never shown to a person
  hostReady: "The host reports it ready for review, not a draft.",
} as const;

/**
 * Save or clear the person's draft request for the opened branch right before
 * talking to the host: a lost answer keeps prerequisite readiness off that
 * branch, a refused preflight leaves state untouched, and a brand-new ready
 * opening clears any stale mark for that branch without touching other branches.
 */
export function recordAskedDraft(
  tasks: ChangeDeliveryOptions["tasks"],
  taskId: string,
  branch: string,
  state: { draft?: boolean; existing: boolean; squash?: boolean },
): void {
  const held = tasks.get(taskId)?.delivery?.askedDraft ?? [];
  if (state.draft && !state.squash) {
    if (!held.includes(branch))
      tasks.delivery.recordChangeEvidence(taskId, { askedDraft: [...held, branch] });
  } else if (!state.existing && !state.draft && held.includes(branch)) {
    const rest = held.filter((item) => item !== branch);
    tasks.delivery.recordChangeEvidence(taskId, { askedDraft: rest.length ? rest : undefined });
  }
}

/** Record an upstream contribution's open state and draft flag right after opening or updating it. */
export function recordOpenedContributionState(
  tasks: ChangeDeliveryOptions["tasks"],
  taskId: string,
  change: ForgeChange,
): void {
  const delivery = tasks.get(taskId)?.delivery;
  if (!contributesUpstream(delivery?.contribution) || change.number === undefined) return;
  const before = delivery?.contributionState;
  const draft = change.draft === true;
  if (
    before?.number !== change.number ||
    before.state !== "open" ||
    (before.draft === true) !== draft
  )
    tasks.delivery.recordChangeEvidence(taskId, {
      contributionState: {
        number: change.number,
        state: "open",
        ...(draft ? { draft: true } : {}),
        ...(before?.number === change.number && before.updatedAt
          ? { updatedAt: before.updatedAt }
          : {}),
      },
    });
}

/** The draft status sentences appended to open_change's answer for a branch. */
export function draftOpenAnswer(
  tasks: ChangeDeliveryOptions["tasks"],
  taskId: string,
  branch: string,
  change: ForgeChange,
  asked: boolean | undefined,
): string[] {
  const askedDraft = askedDraftForBranch(tasks.get(taskId)?.delivery, branch);
  return [
    asked && !change.draft ? DRAFT_OPEN_WORDS.hostReady : "",
    (asked || askedDraft) && change.draft ? DRAFT_OPEN_WORDS.kept : "",
  ];
}
