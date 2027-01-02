import { appTool } from "../axi/appToolWords";
import type { InboxStore } from "../storage/inboxStore";
import { projectBranchStopped } from "./batchSentBackWords";
import { approvalOwner, type MergeIssuer, NEW_MERGE_OFFER } from "./mergeIssuerWords";
import type { WakeFacts } from "./wakes";

/**
 * What a crewmate runs before it pushes an approved change brought onto a newer version, in every
 * wake that asks for that. A project can ask for less than its whole validation there, even for no
 * check before the push, and those rules win; the whole validation is only for a project that says
 * nothing about such a change.
 */
// i18n-exempt: served to a crewmate, never shown to a person (docs/i18n.md, "What stays English")
export const REBUILD_CHECKS =
  "run what your project's rules ask of a change rebuilt or brought up to date like this, which can be nothing before the push, or your validation again if no rule covers it";

export function conflictWakeOnce(head: string): string {
  return `check-conflict:${head}`;
}

/** A stop sent before both readers shared a receipt still counts after an update. */
export function conflictWakeWasSent(
  inbox: Pick<InboxStore, "woken">,
  taskId: string,
  head: string,
): boolean {
  return (
    inbox.woken(taskId, conflictWakeOnce(head)) ||
    inbox.woken(taskId, `kept-merge-stopped:conflict:${head}`)
  );
}

export function keptRepairDeclaration(
  head: string,
  issuer: MergeIssuer | undefined,
  exactOffer: boolean | undefined,
): string {
  // i18n-exempt: repair guidance served to a crewmate
  return exactOffer || issuer === "direction"
    ? NEW_MERGE_OFFER
    : `When you push a new version, declare it with ${appTool("check_change")} conflictRepair from ${head}: impact none keeps ${approvalOwner(issuer)} approval and the app merges once its checks pass, with no new merge card; changed-work ends the approval and you put up a new merge card.`;
}

export function renderKeptMergeStopped(
  facts: Extract<WakeFacts, { kind: "kept-merge-stopped" }>,
): string {
  if (facts.projectBranch && facts.wait !== "host-removed") return projectBranchStopped(facts);
  const declare = keptRepairDeclaration(facts.head, facts.issuer, facts.exactOffer);
  // i18n-exempt: served to the crewmate, never shown to a person
  const ask =
    facts.wait === "conflict"
      ? `${facts.place} cannot merge ${facts.head}: it conflicts with, or is behind, the branch work goes into. Bring the branch up to date with that branch, ${REBUILD_CHECKS}, push, and read the current check facts.`
      : facts.wait === "repair"
        ? `The pull request is past the version the approval covers (${facts.head}), or your branch holds commits past it that were never pushed. Push any such commits and say what changed.`
        : `${facts.place} removed ${facts.head} from the merge queue of its branch without merging it. Read why on the pull request's page (failed checks of the queue's group, a conflict with the branch, or someone removed it). Fix a fault in the change in a new version; with nothing left to change, answer the removal with ${appTool("check_change")}'s answered verdict at ${facts.head}, and the app sends that version to the queue once more when your turn ends.`;
  // i18n-exempt: served to the crewmate, never shown to a person
  return `[fm-op] ${approvalOwner(facts.issuer, true)} kept merge of your approved change stopped: ${ask} ${declare} The host's words: ${facts.text}`;
}
