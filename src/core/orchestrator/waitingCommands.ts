import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";

export function runsPi(task: TaskRuntime | undefined): boolean {
  // A placed session's backend comes from the conversation, not the home registry.
  return (task?.session?.resume()?.backend ?? task?.backend) === "pi";
}

export function piJobReplies(core: CrewCore, task: TaskRuntime, ids: readonly number[]): string[] {
  if (!runsPi(task)) return [];
  return ids.flatMap((id) => {
    const facts = core.options.inbox.get(id)?.facts;
    return facts?.kind === "job-exit" ? [facts.jobId] : [];
  });
}

export function releasePiShellAfterSteer(
  core: CrewCore,
  task: TaskRuntime,
  ids: readonly number[],
  captainRows: ReadonlySet<number>,
): void {
  if (!runsPi(task)) return;
  const warned = ids.some((id) => {
    const kind = core.options.inbox.get(id)?.facts?.kind;
    return kind === "heavy-run-over-ask" || kind === "heavy-run-graphics";
  });
  const guided = ids.some((id) => captainRows.has(id));
  if (!warned && !guided) return;
  // Pi checks its steer queue as the tool returns, so enqueue the message before releasing the shell.
  void moveWaitingCommands(core, task.id, warned ? undefined : true).catch((caught: unknown) => {
    console.warn("[crew] Could not release a command after steering:", caught);
  });
}

/** How long the home waits to hear whether a command moved: the client's own three seconds and a work computer's link. */
const MOVE_COMMANDS_MS = 5_000;

/**
 * Moves the shell commands a running turn waits on to the background, when a
 * steer enters that turn. True once one moved, so a heavy-run warning can
 * explain why the command is now a job.
 */
export async function moveWaitingCommands(
  core: CrewCore,
  taskId: string,
  afterGuidance?: true,
): Promise<true | undefined> {
  const task = core.tasks.get(taskId);
  if (!task?.session?.backgroundCommands || !task.turn.running || task.turn.closing) return;
  if (
    task.session.controlProfile.steer === "followup-queue" ||
    core.reviewBuilderOf(core.options.tasks.get(taskId)) !== undefined ||
    core.facts.outOfReach(taskId) ||
    core.updates.heldForUpdate(taskId) ||
    core.facts.inBacklog(taskId)
  )
    return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), MOVE_COMMANDS_MS);
  });
  try {
    const moved = task.session.backgroundCommands(afterGuidance).catch(() => false);
    return (await Promise.race([moved, late])) || undefined;
  } finally {
    clearTimeout(timer);
  }
}
