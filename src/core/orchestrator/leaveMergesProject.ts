import { mergeEffectOf } from "@shared/cardActionEffects";
import { mergeActionsOf } from "@shared/mergeHeld";
import { leavesMerges, type RepoView } from "@shared/repos";

export type { RepoView };

import { appTool } from "../axi/appToolWords";
import { TaskService } from "../tasks/taskService";
import type { CardService } from "./cardService";
import { SUPERVISOR_STEER } from "./crewRuntime";
import type { CrewSteer } from "./crewSteer";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import type { IdleLadder } from "./idleLadder";
import { mergeTargetRepoId } from "./mergeTarget";
import type { SettleOwners } from "./settleOwners";

/** What a supervisor gives the Leave merges to me transition. */
export interface LeaveMergesHost {
  readonly options: CrewSupervisorOptions;
  readonly cards: CardService;
  readonly settling: SettleOwners;
  readonly steer: CrewSteer;
  readonly ladder: IdleLadder;
  readonly now: () => number;
}

/** Whether the project a task's merge happens in leaves merges to the person. */
export function leavesMergesForTask(
  host: Pick<LeaveMergesHost, "options">,
  taskId: string,
  reviewId?: string,
): boolean {
  const repoId = mergeTargetRepoId(host.options.tasks.get(taskId), reviewId);
  return leavesMerges(repoId ? host.options.repos.get(repoId) : undefined);
}

/**
 * The captain turned on Leave merges to me (Settings → Projects) for a
 * project: every kept merge approval in that project ends, every open
 * merge card in it comes down whichever author wrote it, and each
 * crewmate whose card came down or whose kept approval ended hears to show
 * its finished change as a ready note, never a merge.
 */
export function applyLeaveMerges(host: LeaveMergesHost, repo: RepoView): void {
  if (!leavesMerges(repo)) return;
  const now = host.now();
  for (const record of host.options.tasks.list()) {
    if (TaskService.isClosed(record)) continue;
    // The projects this task's changes merge in: its selected target and
    // each named review's own project (INF-2510).
    const targets = [
      mergeTargetRepoId(record),
      ...(record.delivery?.mergeReviews ?? []).map((review) => review.repoId ?? record.repoId),
    ];
    if (!targets.includes(repo.id)) continue;
    // i18n-exempt: approval-end note served to the first mate and crewmates
    const ended = host.settling.approvals.endAuthorization(
      record.id,
      "revoked",
      "this project leaves merges to the person",
      { holds: true, feed: true },
    );
    if (ended) host.steer.announceReach(record.id);
    let withdrawn = false;
    for (const card of [...host.cards.values()]) {
      if (card.taskId !== record.id) continue;
      const mergeActions = mergeActionsOf(card);
      if (
        !mergeActions.some((action) => {
          const merge = mergeEffectOf(action);
          return merge !== undefined && mergeTargetRepoId(record, merge.review) === repo.id;
        })
      )
        continue;
      // i18n-exempt: card resolution words shown on the card's record
      host.cards.takeDown(
        card.id,
        "The project leaves merges to the person. No merge card is offered.",
      );
      if (record.delivery?.captainWait?.cardId === card.id)
        host.options.tasks.delivery.clearCaptainWait(record.id);
      withdrawn = true;
    }
    if (withdrawn) host.ladder.syncCaptainGate(record.id, now);
    if (!withdrawn && !ended) continue;
    // i18n-exempt: wake words served to the crewmate
    const wake = `The captain turned on Leave merges to me for ${repo.name}. Any open merge card in it was taken down and any kept merge ended, though a pull request already in the project's own merge queue may still merge there. Show a finished change as a ready note with no merge action by calling ${appTool("show_merge_card")} with the current story, or report its finished work with the change link. Never offer a merge in this project: the person merges where the project lives.`;
    void host.steer.steerInternal(record.id, wake, SUPERVISOR_STEER).catch(() => undefined);
  }
}
