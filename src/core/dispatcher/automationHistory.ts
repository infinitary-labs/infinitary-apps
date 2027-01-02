import type { AutomationRun } from "@shared/automation";
import type { InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import type { RunView } from "../orchestrator/scheduleRunView";
import { eventCounts, foldedEvents } from "../storage/scheduleStore";

/** A rule's recent runs as Settings → Automation reads them (`inf:automation:history`). */
export function automationHistoryOf(
  services: CoreServices,
  id: string,
): InvokeResponse<"inf:automation:history"> {
  const shown = shownCards(services);
  return services.scheduler.history(id).map((run) => runOf(services, shown, run));
}

/** One run by its rule and id while its record is kept (`inf:automation:run`). */
export function automationRunOf(
  services: CoreServices,
  id: string,
  runId: number,
): InvokeResponse<"inf:automation:run"> {
  const run = services.scheduler.run(id, runId);
  return run
    ? { ...runOf(services, shownCards(services), run), ...foldedEvents(run.events) }
    : null;
}

type Shown = ReadonlyMap<string, { title: string }>;

function shownCards(services: CoreServices): Shown {
  return new Map(services.supervisor.cards.snapshot().map((card) => [card.id, card]));
}

/**
 * One run as the history answers it. What a delivery led to is read as it
 * is now: a task by its key, a card by its title, and whether that card is
 * still up.
 */
function runOf(services: CoreServices, shown: Shown, run: RunView): AutomationRun {
  return {
    id: run.id,
    revision: run.revision,
    plannedAt: run.plannedAt,
    firedAt: run.firedAt,
    catchUp: run.catchUp,
    missed: run.missed,
    ...eventCounts(run.events),
    prompt: run.prompt,
    // A screened run reads as never sent, with no reason; `screened` says why.
    delivery: run.state === "screened" ? "cancelled" : run.state,
    settledAt: run.settledAt,
    ...(run.cancelReason ? { cancelReason: run.cancelReason } : {}),
    tasks: run.tasks.flatMap((taskId) => {
      const task = services.tasks.get(taskId);
      return task ? [{ id: task.id, key: task.key, title: task.title }] : [];
    }),
    cards: run.cards.flatMap((cardId): { id: string; title: string; open: boolean }[] => {
      const open = shown.get(cardId);
      if (open) return [{ id: cardId, title: open.title, open: true }];
      const past = services.supervisor.cards.past(cardId);
      return past ? [{ id: cardId, title: past.title, open: false }] : [];
    }),
    ...(run.found ? { found: run.found } : {}),
    ...(run.sourceCommit ? { sourceCommit: run.sourceCommit } : {}),
  };
}
