import { englishOf, type SaidPart, saidPart } from "@shared/i18n/said";
import type { KnowledgeBinding } from "../session/tools";
import type { TaskWorkspace } from "../workspace/workspaceService";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import { NotAcceptedError } from "./moveErrors";

/**
 * A task's copy in the folder the person chose is not in its place
 * (`WorkspaceService.lostCopy`): gone, or another checkout stands there. No
 * conversation opens, goes on or reads in it. The task's words wait unspent
 * on its lane, whose next pass asks again, so the task goes on by itself once
 * its copy is back.
 */
export class CopyNotThere extends NotAcceptedError {
  readonly said: SaidPart;
  constructor(path: string) {
    const why = saidPart("projectsCopiesNotThere", { path });
    super(englishOf(why));
    this.said = why;
  }
}

/**
 * Refuses a lost copy with `CopyNotThere`. Undefined, with nothing to wait
 * for, for a task with no copy here and while no folder was ever chosen: an
 * open that must register its crewmate before it returns stays in its own turn.
 */
export function refuseLostCopy(
  core: Pick<CrewCore, "options">,
  copy: TaskWorkspace,
): Promise<void> | undefined {
  const asked = copy.cwd ? core.options.workspace.lostCopy(copy) : undefined;
  return asked?.then((lost) => {
    if (lost) throw new CopyNotThere(copy.cwd);
  });
}

/**
 * The task's knowledge pair. A read checks a kept source's file in the task's
 * copy here, which may have been replaced while the turn ran.
 */
export function readInCopy(
  core: Pick<CrewCore, "options">,
  task: Pick<TaskRuntime, "workspace">,
  binding: KnowledgeBinding,
): KnowledgeBinding {
  return {
    ...binding,
    read: (input) => {
      const asked = task.workspace && refuseLostCopy(core, task.workspace);
      return asked ? asked.then(() => binding.read(input)) : binding.read(input);
    },
  };
}

/** Says why the task waits, once until its conversation opens again. */
export function sayCopyNotThere(core: CrewCore, taskId: string, refusal: CopyNotThere): void {
  if (core.sessions.copyNotThere.has(taskId)) return;
  core.sessions.copyNotThere.add(taskId);
  core.options.tasks.note(taskId, refusal.said, { news: true, feed: true });
}

/** Ends a turn no model took, its words unspent, and lets its conversation go. */
export function endTurnNotInCopy(core: CrewCore, task: TaskRuntime, refusal: CopyNotThere): void {
  task.turn.hold({ unstarted: true, notOpen: true });
  core.sessions.releaseSession(task);
  if (core.tasks.get(task.id) === task) core.tasks.delete(task.id);
  sayCopyNotThere(core, task.id, refusal);
}
