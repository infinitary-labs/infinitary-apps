import { tagExpressionRefusal } from "@shared/tagExpression";
import {
  appEventSource,
  TASK_CLOSED_EVENT as TASK_CLOSED_SPEC,
  TASK_EVENTS_ID,
  TASK_TAGGED_EVENT as TASK_TAGGED_SPEC,
  WAIT_PR_OPENED_EVENT as WAIT_PR_OPENED_SPEC,
} from "../integrations/appEvents";
import type { IntegrationEventSpec } from "../integrations/binding";
import type { IntegrationsService } from "../integrations/service";
import type { TaskEvent } from "../storage/taskEventStore";
import type { TaskRecord } from "../storage/taskRecords";
import { closedIn } from "../tasks/taskCloses";
import { TaskService } from "../tasks/taskService";
import type { EventLook, EventReading, ListenedEvent, SchedulerEvents } from "./scheduler";
import type { TagWaits } from "./tagWaits";

/**
 * The app's own task events an Automation rule can listen for beside the
 * integrations' (docs/automation.md, "A task closes"), declared with the
 * app's other events (`APP_EVENTS`) so Settings and the agents list them.
 * A task's close is how a dependency between tasks is said everywhere
 * else, so a rule can wait for one: "Not until" waits through it
 * (docs/card-authoring.md).
 */
export { TASK_EVENTS_ID };
export const TASK_CLOSED_EVENT = TASK_CLOSED_SPEC.name;
/** One tag holds every merged part of the named tasks (docs/automation.md, "Work reaches a tag"). */
export const TASK_TAGGED_EVENT = TASK_TAGGED_SPEC.name;
/** A task another open task waits on opens a pull request (docs/automation.md, "A task it waits on opens a pull request"). */
export const WAIT_PR_OPENED_EVENT = WAIT_PR_OPENED_SPEC.name;

type TaskReader = {
  resolve(ref: string): TaskRecord | undefined;
  /** Offered only by the task record itself, so a reader without it tells no wait_pr_opened. */
  openedOnWaits?: TaskService["openedOnWaits"];
};

/** The task keys a task_tagged rule's tasks filter names, split on commas and spaces. */
export function taggedTaskRefs(filter: Record<string, string> | undefined): string[] {
  return (filter?.tasks ?? "").split(/[\s,]+/).filter(Boolean);
}

/** Why a task_tagged rule's filter could never be looked with; undefined when it can. */
function taggedFilterRefusal(
  tasks: TaskReader,
  filter: Record<string, string> | undefined,
): string | undefined {
  const refs = taggedTaskRefs(filter);
  // i18n-exempt: served to the agent that made the wait
  if (refs.length === 0) return "Name the tasks by their keys.";
  const unknown = refs.find((ref) => !tasks.resolve(ref));
  // i18n-exempt: served to the agent that made the wait
  if (unknown) return `No task is named "${unknown}". Name each task by its key.`;
  return tagExpressionRefusal(filter?.tag);
}

function taskEvent(tasks: TaskReader, spec: IntegrationEventSpec): ListenedEvent {
  return {
    integration: TASK_EVENTS_ID,
    connection: TASK_EVENTS_ID,
    name: appEventSource(TASK_EVENTS_ID)?.name ?? "Tasks",
    event: spec.name,
    label: spec.label,
    kind: TASK_EVENTS_ID,
    every: spec.every,
    filters: [...(spec.filters ?? [])],
    atOnce: true,
    // One tag holding the work is the whole event: its rule completes once it ran.
    ...(spec === TASK_TAGGED_SPEC ? { once: true as const } : {}),
    // A task key that names no task could only fire at once, or never: refuse it.
    checkFilter: (filter) => {
      if (spec.name === TASK_TAGGED_SPEC.name) return taggedFilterRefusal(tasks, filter);
      const ref = filter?.task?.trim() ?? "";
      if (spec.name === WAIT_PR_OPENED_SPEC.name && !ref) return undefined;
      return tasks.resolve(ref)
        ? undefined
        : `No task is named "${ref}". Name the task by its key.`;
    },
  };
}

const TASK_EVENT_SPECS = [TASK_CLOSED_SPEC, TASK_TAGGED_SPEC, WAIT_PR_OPENED_SPEC];

/** What an opening did: opened the pull request, with its link, or pushed the branch that is a batched project's change. */
function openedChange(event: TaskEvent): string {
  const data = event.data ?? {};
  const label = typeof data.changeLabel === "string" && data.changeLabel ? data.changeLabel : "";
  const url = typeof data.prUrl === "string" ? ` ${data.prUrl}` : "";
  // i18n-exempt: the event's item, served to the first mate in the rule's prompt
  if (typeof data.prNumber === "number")
    return `opened pull request ${label || `#${data.prNumber}`}${url}`;
  // i18n-exempt: the event's item, served to the first mate in the rule's prompt
  return label ? `pushed the branch ${label}` : `recorded ${event.text}`;
}

/**
 * The pull requests opened since the cursor, the event id the last look
 * read up to, each once for every open task its opener blocked when it
 * opened, or only for the filter's waiting task.
 */
function openedOnWaitsLook(
  tasks: TaskReader,
  cursor: string | null,
  filter: Record<string, string> | undefined,
): EventLook {
  const after = cursor === null ? null : Number(cursor);
  const read = tasks.openedOnWaits?.(Number.isSafeInteger(after) ? after : null);
  if (!read) return { cursor: cursor ?? "0", items: [] };
  const ref = filter?.task?.trim();
  const only = ref ? (tasks.resolve(ref)?.id ?? null) : undefined;
  const items = read.opened.flatMap(({ event, waiterId }) => {
    if (only !== undefined && waiterId !== only) return [];
    const waiter = tasks.resolve(waiterId);
    const opener = tasks.resolve(event.taskId);
    if (!waiter || !opener || TaskService.isClosed(waiter)) return [];
    return [
      {
        id: `opened:${event.id}:${waiter.id}`,
        // i18n-exempt: the event's item, served to the first mate in the rule's prompt
        summary: `${waiter.key || waiter.id} ${waiter.title} waits on ${opener.key || opener.id} ${opener.title}, which ${openedChange(event)}`,
      },
    ];
  });
  return { cursor: String(read.newest), items };
}

/**
 * The task events as an event rule reaches them. A close look answers the
 * named task's close once it is closed, whatever closed it; a task the
 * record no longer holds counts as closed. Each cursor only marks that the rule
 * looked, so what happened before the rule's first look still fires it on
 * the next one, and the item's id is carried once, so it never fires twice.
 * A tag look, offered only with the host's tag waits, answers once one tag
 * holds every merged part of the named tasks (`TagWaits.holding`), read
 * again from git on every look; its rule completes after that one run.
 * An opened-on-wait look, offered only with the task record's own read,
 * keeps the newest event id it read as its cursor and answers each pull
 * request opened since, once for every open task its opener blocked.
 */
export function taskEvents(tasks: TaskReader, tagged?: Pick<TagWaits, "holding">): SchedulerEvents {
  return {
    find: (integration, event) => {
      const spec = TASK_EVENT_SPECS.find((known) => known.name === event);
      if (spec === TASK_TAGGED_SPEC && !tagged) return undefined;
      if (spec === WAIT_PR_OPENED_SPEC && !tasks.openedOnWaits) return undefined;
      return isTaskEvents(integration) && spec ? taskEvent(tasks, spec) : undefined;
    },
    look: async (_integration, event, cursor, filter): Promise<EventLook> => {
      if (event === WAIT_PR_OPENED_EVENT) return openedOnWaitsLook(tasks, cursor, filter);
      if (event === TASK_TAGGED_EVENT) {
        const named = taggedTaskRefs(filter).map((ref) => tasks.resolve(ref));
        const known = named.filter((task): task is TaskRecord => task !== undefined);
        const holding =
          tagged && known.length === named.length
            ? await tagged.holding(known, filter?.tag)
            : undefined;
        const keys = known.map((task) => task.key || task.id).join(", ");
        return {
          cursor: "looked",
          items: holding
            ? [
                {
                  // The tasks alone, never the tag: another tag later found first is the same event.
                  id: `tagged:${known.map((task) => task.id).join(",")}`,
                  // i18n-exempt: the event's item, served to the first mate in the rule's prompt
                  summary: `${keys} reached tag ${holding.tag} in ${holding.project}`,
                },
              ]
            : [],
        };
      }
      const ref = filter?.task ?? "";
      const task = tasks.resolve(ref);
      if (task && !TaskService.isClosed(task)) return { cursor: "looked", items: [] };
      return {
        cursor: "looked",
        items: [
          {
            id: `closed:${task?.id ?? ref}`,
            summary: task ? `${task.key} ${task.title} closed` : `${ref} is gone`,
          },
        ],
      };
    },
  };
}

function isTaskEvents(integration: string): boolean {
  return appEventSource(integration)?.id === TASK_EVENTS_ID;
}

/**
 * The integrations as an event rule reaches them (docs/automation.md,
 * "Events"), with one reading of what is connected for a caller asking
 * about many rules at once.
 */
export function integrationEvents(
  integrations: Pick<IntegrationsService, "listenable" | "reading" | "look" | "show">,
): SchedulerEvents {
  // A hold's rule hands what arrived to its task, whose conversation then holds the words.
  const lookThrough =
    (look: IntegrationsService["look"]): SchedulerEvents["look"] =>
    (integration, event, cursor, filter, connection, task, project) =>
      look(
        integration,
        event,
        cursor,
        filter,
        connection,
        task ? { kind: "task", taskId: task } : undefined,
        project,
      );
  return {
    find: (integration, event) => integrations.listenable(integration, event),
    refused: (integration) => {
      const shown = integrations.show(integration);
      return "refused" in shown && typeof shown.text === "string" ? shown.text : undefined;
    },
    snapshot: () => {
      const reading = integrations.reading();
      return {
        find: (integration, event) => reading.listenable(integration, event),
        look: lookThrough(reading.look),
      };
    },
    look: lookThrough((...args) => integrations.look(...args)),
  };
}

export function withTaskEvents(
  tasks: TaskReader,
  others?: SchedulerEvents,
  tagged?: Pick<TagWaits, "holding">,
): SchedulerEvents {
  const own = taskEvents(tasks, tagged);
  const across = (theirs: EventReading | undefined): EventReading => ({
    find: (integration, event) => own.find(integration, event) ?? theirs?.find(integration, event),
    look: (integration, event, cursor, filter, connection, task, project) =>
      isTaskEvents(integration)
        ? own.look(integration, event, cursor, filter, connection)
        : theirs
          ? theirs.look(integration, event, cursor, filter, connection, task, project)
          : Promise.reject(new Error(`Nothing connected tells "${event}" from "${integration}".`)),
  });
  return {
    ...across(others),
    // A task source's name is always its own, so only another source's name is refused.
    refused: (integration) =>
      isTaskEvents(integration) ? undefined : others?.refused?.(integration),
    snapshot: () => across(others?.snapshot?.() ?? others),
  };
}

/**
 * Every pull request a task opens looks at once at the task events' rules,
 * as a close does (`lookOnClose`), so a task waiting on its opener hears of
 * it before the next minute. Returns the unsubscribe.
 */
export function lookOnPullRequest(
  tasks: Pick<TaskService, "onChange">,
  scheduler: { lookNow(integration: string): void },
): () => void {
  return tasks.onChange((change) => {
    if (change.events.some((event) => event.kind === "pr_opened"))
      scheduler.lookNow(TASK_EVENTS_ID);
  });
}

/**
 * Every close looks at once at the rules waiting for one, rather than at
 * the next minute. Returns the unsubscribe.
 */
export function lookOnClose(
  tasks: Pick<TaskService, "onChange">,
  scheduler: { lookNow(integration: string): void },
): () => void {
  return tasks.onChange((change) => {
    if (closedIn(change).length > 0) scheduler.lookNow(TASK_EVENTS_ID);
  });
}
