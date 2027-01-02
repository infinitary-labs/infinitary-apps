import type { FirstmateAgentOptions } from "./firstmateAgentOptions";

/** The task a message points at; `opened` says the captain opened that task, or replied under its card. */
export interface MessageHint {
  taskId: string;
  opened: boolean;
}

/**
 * The task a turn points at without saying so: an explicit record-card
 * task id, else a past card's task, else the on-screen card's task, else the
 * decision row an on-screen Firstmate decision card carries. A hint only - the
 * fallback prefers it, the tools decide. A card only on screen is not
 * `opened` unless the captain wrote the message in its thread, so nothing tells the first mate the message is about its task. A
 * message sent again keeps whether the first one was.
 */
export function messageHint(
  { tasks, supervisor }: Pick<FirstmateAgentOptions, "tasks" | "supervisor">,
  turn: string | { taskId?: string; retryOf?: string; aboutCardId?: string },
  visibleCardId: string | undefined,
  pastCardId?: string,
): MessageHint | undefined {
  if (typeof turn !== "string") {
    const explicit = turn.taskId?.trim();
    if (explicit && tasks.get(explicit)) {
      const first = turn.retryOf ? tasks.capture.getAsk(turn.retryOf) : undefined;
      return { taskId: explicit, opened: !first || first.deliveryFacts.hintOpened === true };
    }
  }
  const past = pastCardId ? supervisor.cards.past(pastCardId) : undefined;
  if (past?.taskId && tasks.get(past.taskId)) return { taskId: past.taskId, opened: true };
  if (!visibleCardId) return undefined;
  const card = supervisor.cards.snapshot().find((c) => c.id === visibleCardId);
  if (!card) return undefined;
  const taskId =
    card.taskId && tasks.get(card.taskId)
      ? card.taskId
      : tasks.capture.openDecisionFor(card.id)?.id;
  const repliedUnder = typeof turn !== "string" && turn.aboutCardId?.trim() === card.id;
  return taskId ? { taskId, opened: repliedUnder } : undefined;
}
