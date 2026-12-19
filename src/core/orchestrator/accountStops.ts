import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import { stopTurnSafely } from "./safeStop";

/**
 * Crew turns stop at a safe point on an account that must not serve them
 * any longer (docs/quota.md, "Keep going on credits"; docs/subscriptions-tab.md,
 * "Pausing an account"). A hold on a lane only keeps the next turn from
 * starting, and a turn already running would go on spending on the
 * account until it ends: with Keep going on credits off, a turn running
 * when the included allowance ran out would go on billing extra usage the
 * provider allows.
 *
 * Each stop is the cost limit's (`stopTurnSafely`): the calls the
 * turn runs finish and keep their results, and a `turn-resumed` row on its
 * lane carries it on. A spent allowance's hold keeps that row until the
 * account serves again or the task moves to another account
 * (`ClaudeRunoutMoves`); a paused account's turn lets its conversation go
 * once it ends, so the row reopens it on another account
 * (`AccountSelector.reselectForResume`).
 */

/** A turn the app can stop now: running, and not already closing or paused. */
function stoppable(task: TaskRuntime): boolean {
  return task.turn.running && !task.turn.closing && task.turn.pause === undefined;
}

/**
 * Stop each running turn whose account a spent allowance now holds
 * (`AccountHolds.heldBy`, account-wide `no_headroom`): run whenever a
 * cut-off is recorded (`CrewSupervisor.reconcileCutOffs`).
 */
export function stopOnHeldAccounts(core: CrewCore): void {
  for (const task of [...core.tasks.values()]) {
    if (!stoppable(task)) continue;
    const record = core.options.tasks.get(task.id);
    if (!record) continue;
    const held = core.ladder.heldBy({
      id: record.id,
      accountId: record.accountId ?? null,
      deviceId: record.deviceId ?? null,
    });
    if (held?.cutOff.class !== "no_headroom" || held.cutOff.model !== undefined) continue;
    stopTurnSafely(core.options.inbox, task, "account");
  }
}

/**
 * The captain paused one of this Mac's accounts: each crewmate on it here
 * stops its running turn at a safe point, and lets its conversation go as
 * soon as it is idle (`leaveWhenIdle`), so its next turn opens on another
 * account. A task on a computer that runs work is bound to that computer's
 * own account, never this Mac's, so it never matches (`disconnectAccount`
 * reads the same binding).
 */
export function leaveAccount(core: CrewCore, accountId: string): void {
  for (const task of [...core.tasks.values()]) {
    if (task.accountId !== accountId || task.turn.closing) continue;
    task.leavingAccount = true;
    if (stoppable(task)) stopTurnSafely(core.options.inbox, task, "account");
    else if (!task.turn.busy) leaveWhenIdle(core, task);
  }
}

/**
 * A crewmate marked to leave its account (`leaveAccount`) is idle: its
 * session goes, and its lane reopens the conversation on an account that
 * serves. False when it was not marked, so its lane delivers as usual.
 */
export function leaveWhenIdle(core: CrewCore, task: TaskRuntime): boolean {
  if (!task.leavingAccount) return false;
  // As an account switch lets go (`switchTaskAccount`): a background job of
  // its client's own does not keep it on the paused account.
  core.sessions.releaseSession(task);
  if (core.tasks.get(task.id) === task) core.tasks.delete(task.id);
  void core.watch.sweepTaskLane(task.id, core.now());
  return true;
}
