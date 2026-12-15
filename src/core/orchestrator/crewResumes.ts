import { DaybreakBlocked } from "@shared/daybreakWords";
import { CardChoiceUnavailableError } from "./cardActions";
import type { CrewCore } from "./crewCore";
import type { MoveTarget, TaskRuntime } from "./crewRuntime";
import type { CrewmateRestart } from "./crewSession";
import { openOnLane } from "./repairConversations";

export class CrewResumes {
  private readonly resuming = new Map<string, Promise<TaskRuntime>>();

  constructor(
    private readonly core: CrewCore,
    private readonly open: (
      taskId: string,
      move?: MoveTarget,
      restart?: CrewmateRestart,
      daybreakRequestId?: string,
    ) => Promise<TaskRuntime>,
  ) {}

  /**
   * Reopen the session of an idle task left by a previous process, or of
   * one moving to another provider (`move`, INF-849): it opens on the
   * move's model and account in the same working copy, resuming the same
   * conversation when the new backend can reopen it. With `restart`, a new
   * conversation opens instead, told why and where the earlier one is: a
   * task that moved to another computer (docs/helper.md, "Moving a started
   * task"). A task has one crewmate at a time (INF-2556). A plain resume
   * while the task's conversation is opening joins that open, and a plain
   * resume of a task whose crewmate already holds the conversation returns
   * that crewmate: a computer that runs work can ask for the conversation
   * (`adoptPlaced`) before it has answered the open a move or a wake asked
   * of it, and two wakes after a restart each ask for it. A move or a
   * restart waits for an open under way to end first; the move let go of
   * that crewmate, so its open ends without one (`openResumed`).
   */
  resumeTask(
    taskId: string,
    move?: MoveTarget,
    restart?: CrewmateRestart,
    daybreakRequestId?: string,
  ): Promise<TaskRuntime> {
    try {
      this.checkDaybreakAdmission(taskId, daybreakRequestId);
    } catch (caught) {
      return Promise.reject(caught);
    }
    const replaces = move !== undefined || restart !== undefined || daybreakRequestId !== undefined;
    const opening = this.resuming.get(taskId);
    if (opening && !replaces) return opening;
    const live = this.core.tasks.get(taskId);
    if (!opening && !replaces && live?.session && !live.turn.closing) return Promise.resolve(live);
    const ran = replaces || live ? undefined : this.core.moves.switchBeforeOpen(taskId);
    if (ran) return ran.then(() => this.core.tasks.get(taskId) ?? this.resumeTask(taskId));
    const open = () =>
      openOnLane(
        this.core,
        taskId,
        { move, restart, keepConversation: daybreakRequestId !== undefined },
        (m, r) => this.open(taskId, m, r, daybreakRequestId),
      );
    const resuming = opening ? opening.then(open, open) : open();
    this.resuming.set(taskId, resuming);
    const opened = () => {
      if (this.resuming.get(taskId) === resuming) this.resuming.delete(taskId);
    };
    resuming.then(opened, opened);
    return resuming;
  }

  checkDaybreakAdmission(taskId: string, requestId?: string): void {
    const hold = this.core.options.inbox.daybreakHold(taskId);
    if (requestId !== undefined && hold?.failure.requestId !== requestId)
      throw new CardChoiceUnavailableError("action-changed");
    if (
      requestId !== undefined &&
      (this.core.options.tasks.get(taskId)?.pendingSettle || this.core.facts.inBacklog(taskId))
    )
      throw new CardChoiceUnavailableError("not-ready");
    if (hold && requestId === undefined) throw new DaybreakBlocked(hold.failure);
  }
}
