import { englishOf, type SaidPart, saidPart } from "@shared/i18n/said";
import type { KnowledgeBinding } from "../session/tools";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import { NotAcceptedError } from "./moveErrors";
import { workspaceOf } from "./taskClose";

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

const copyOf = ({ options }: Pick<CrewCore, "options">, taskId: string) => {
  const record = options.tasks.get(taskId);
  return record && workspaceOf(record);
};

/**
 * Refuses a lost copy with `CopyNotThere`. Its record says whether a task has
 * a copy here: one that works in place, or repairs a missing folder from the
 * one above it, works in a folder that carries no mark. Undefined, with
 * nothing to wait for, without one and while no folder was ever chosen: an
 * open that must register its crewmate before it returns stays in its own turn.
 */
export function refuseLostCopy(
  core: Pick<CrewCore, "options">,
  taskId: string,
): Promise<void> | undefined {
  const copy = copyOf(core, taskId);
  if (!copy?.cwd) return undefined;
  return core.options.workspace.lostCopy(copy)?.then((lost) => {
    if (lost) throw new CopyNotThere(copy.cwd);
  });
}

/**
 * The task's knowledge pair. A read checks a kept source's file in the task's
 * copy here, which may have been replaced while the turn ran.
 */
export function readInCopy(
  core: Pick<CrewCore, "options">,
  taskId: string,
  binding: KnowledgeBinding,
): KnowledgeBinding {
  return {
    ...binding,
    read: (input) => {
      const asked = refuseLostCopy(core, taskId);
      return asked ? asked.then(() => binding.read(input)) : binding.read(input);
    },
  };
}

/**
 * Why a turn the conversation's client is about to begin by itself does not
 * go on (`SessionSpec.refuseOwnTurn`): no message of the app's comes before
 * it, so nothing else asked where the copy is. A copy that cannot be checked
 * refuses it too.
 */
export async function refuseOwnTurn(
  core: Pick<CrewCore, "options">,
  taskId: string,
): Promise<string | undefined> {
  try {
    await refuseLostCopy(core, taskId);
    return undefined;
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught);
  }
}

/** Says why the task waits, once until its conversation opens again. */
export function sayCopyNotThere(core: CrewCore, taskId: string, refusal: CopyNotThere): void {
  if (core.sessions.copyNotThere.has(taskId)) return;
  core.sessions.copyNotThere.add(taskId);
  core.options.tasks.note(taskId, refusal.said, { news: true, feed: true });
}

/**
 * Ends a turn no model took, its words unspent, and lets its conversation go.
 * The end of a background task it was to hear goes to its lane instead
 * (`JobEnds.clientEnded`).
 */
export function endTurnNotInCopy(
  core: CrewCore,
  task: TaskRuntime,
  refusal = new CopyNotThere(copyOf(core, task.id)?.cwd ?? ""),
): void {
  task.turn.hold({ unstarted: true, notOpen: true });
  core.sessions.releaseSession(task);
  if (core.tasks.get(task.id) === task) core.tasks.delete(task.id);
  sayCopyNotThere(core, task.id, refusal);
}
