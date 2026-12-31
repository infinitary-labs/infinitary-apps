import { type Fence, fenced } from "@shared/outsideData";
import { renderIntentBrief } from "../orchestrator/intentBrief";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskGraphRefusal } from "../tasks/taskLinkWrites";
import { TaskService } from "../tasks/taskService";
import { IDENTITY_MARKER, RETIRED_MARKER } from "./model";
import {
  type EntryRole,
  FINGERPRINT_MARKER,
  type FiledImport,
  type ImportPlan,
  importMarker,
  OWNED_MARKER,
  type PlanEntry,
  ROLE_MARKER,
} from "./plan";

/**
 * Writes an approved plan through the task owner (`TaskService`), the one
 * writer of tasks, links and markers (docs/tracker-import.md, "Filing"). It
 * never goes through a plan card's chain, which amends only parts that are
 * still unfiled. The captain's approval of the preview is the approval; this
 * runs only after it.
 */

export type FilingContext = {
  repoId: string | null;
  projectId?: string;
  parentId?: string | null;
  /** The fence the tracker's words in each task's goal sit under. */
  fence: Fence;
  newId: () => string;
};

/**
 * Thrown inside the write, which rolls back whole, when the tasks a plan was
 * made against are no longer what it saw: a second approval or another
 * import filed or changed them since. The plan is read again, never forced.
 */
export class StaleImportPlan extends Error {
  /**
   * `unmovable` names a wait the write cannot carry over or add and why: previewing again gives the
   * same plan, so the refusal says what to resolve in the task graph instead.
   */
  constructor(
    readonly sourceId: string,
    readonly unmovable?: string,
  ) {
    super(
      unmovable
        ? // i18n-exempt: refusal served to the agent that shows the preview
          `Nothing was filed: ${unmovable} Resolve that wait in the task graph, then preview the import again.`
        : // i18n-exempt: refusal served to the agent that shows the preview
          `The tasks for ${sourceId} changed since this plan was made; preview the import again.`,
    );
    this.name = "StaleImportPlan";
  }
}

export type Filed = {
  created: { sourceId: string; task: string }[];
  updated: { sourceId: string; task: string }[];
  /** Passive waits closed because the tracker shows the work done, or the captain proceeded anyway. */
  released: { sourceId: string; task: string }[];
  /**
   * Host-written waits between two imported tasks that the tracker no longer shows. An after-merge step
   * writes the same link, so the import cannot tell them apart: it keeps them and lists them for clearance.
   */
  keptWaits: { sourceId: string; task: string; waitsOn: string }[];
};

const WAIT_REASON =
  // i18n-exempt: gate words saved on a task the import files
  "Waiting on tracker work outside the import. It is released only when the tracker shows it done or you proceed anyway.";

/** The tasks earlier imports filed for these source ids, found by their markers. */
export function findFiled(
  tasks: TaskService,
  sourceIds: readonly string[],
): Map<string, FiledImport> {
  const found = new Map<string, FiledImport>();
  for (const sourceId of sourceIds) {
    const hit = tasks.select({ marker: importMarker(sourceId), limit: 1, skip: 0 }).ids[0];
    const record = hit ? tasks.get(hit) : undefined;
    if (!record) continue;
    const markers = tasks.markersOf(record.id);
    const fingerprint = markers
      .find((m) => m.startsWith(FINGERPRINT_MARKER))
      ?.slice(FINGERPRINT_MARKER.length);
    const role = markers.find((m) => m.startsWith(ROLE_MARKER))?.slice(ROLE_MARKER.length) as
      | EntryRole
      | undefined;
    found.set(sourceId, {
      task: record.key,
      fingerprint: fingerprint ?? "",
      role: role ?? "work",
      closed: record.status === "done" || record.status === "dropped",
      active: record.status === "active",
      title: record.title,
      goal: record.goal ?? "",
    });
  }
  return found;
}

function goalOf(entry: PlanEntry, fence: Fence): string {
  return `${entry.lead}\n\n${fenced(entry.external, fence)}`;
}

/** The structured brief a worker starts from, so a later goal edit reaches the saved prompt. */
function briefOf(goal: string): { intent: { goal: string; userWords: string }; prompt: string } {
  const intent = { goal, userWords: "" };
  return { intent, prompt: renderIntentBrief(intent, undefined) };
}

const IDENTITY = [IDENTITY_MARKER, FINGERPRINT_MARKER, ROLE_MARKER];

/**
 * The task's markers after an import: its own three beside every marker the
 * import does not own. Which waits the import owns is not kept in a marker:
 * it is the link's own writer (`host`) between two imported tasks, which has
 * no limit and cannot be forged by a wait someone else added.
 */
function markersFor(tasks: TaskService, id: string, entry: PlanEntry): string[] {
  const keep = tasks.markersOf(id).filter((m) => !IDENTITY.some((p) => m.startsWith(p)));
  return [
    ...keep,
    importMarker(entry.sourceId),
    `${FINGERPRINT_MARKER}${entry.fingerprint}`,
    `${ROLE_MARKER}${entry.role}`,
  ];
}

/** A wait that may be the import's own: written by the host, from an imported task. */
function ownsWait(tasks: TaskService, blockerId: string, waiterId: string): boolean {
  return (
    isImportTask(tasks, blockerId) &&
    tasks.graph
      .linksFrom(blockerId)
      .some((l) => l.toId === waiterId && l.type === "blocks" && l.actor === "host")
  );
}

/** What the saved task still says it is: the identity, role, fingerprint and open or closed state the plan saw. */
function matchesPlan(tasks: TaskService, record: TaskRecord, filed: FiledImport): boolean {
  const markers = tasks.markersOf(record.id);
  const closed = record.status === "done" || record.status === "dropped";
  return (
    markers.includes(`${FINGERPRINT_MARKER}${filed.fingerprint}`) &&
    markers.includes(`${ROLE_MARKER}${filed.role}`) &&
    closed === (filed.closed ?? false) &&
    (record.status === "active") === (filed.active ?? false) &&
    // A title or goal edited since the preview is newer than the plan: no write may overwrite or retire it.
    (filed.title === undefined ||
      (record.title === filed.title && (record.goal ?? "") === (filed.goal ?? "")))
  );
}

/**
 * Creates each new entry's task after the tasks it waits on, updates each
 * changed one in place, makes every wait a `blocks` link, and closes the
 * passive waits the plan releases. All in one write.
 */
export function fileImport(tasks: TaskService, plan: ImportPlan, ctx: FilingContext): Filed {
  const result: Filed = { created: [], updated: [], released: [], keptWaits: [] };
  const markerHolders = (sourceId: string): string[] =>
    tasks.select({ marker: importMarker(sourceId), limit: 2, skip: 0 }).ids;
  // A wait the tracker does not show that the import cannot tell from an after-merge step's: kept, reported.
  const keepAmbiguous = (entry: PlanEntry, record: TaskRecord, waits: TaskRecord[]): void => {
    const wanted = new Set(waits.map((t) => t.id));
    for (const blocker of tasks.graph.waitingOn(record.id))
      if (!wanted.has(blocker.id) && ownsWait(tasks, blocker.id, record.id))
        result.keptWaits.push({
          sourceId: entry.sourceId,
          task: record.key,
          waitsOn: blocker.key,
        });
  };
  tasks.atomic(
    () => {
      const taskOf = new Map<string, TaskRecord>();
      const surviving: { entry: PlanEntry; record: TaskRecord; waits: TaskRecord[] }[] = [];
      for (const entry of plan.entries) {
        const waits = entry.waitsOn
          .map((on) => taskOf.get(on))
          .filter((t): t is TaskRecord => t !== undefined);
        const passive = entry.role !== "work";
        if (entry.action === "create") {
          // What the plan saw must still hold, or it would file a second task for the issue.
          const holders = markerHolders(entry.sourceId);
          const old = entry.supersedes ? tasks.resolve(entry.supersedes.task) : undefined;
          if (entry.supersedes) {
            if (
              !old ||
              holders.length !== 1 ||
              holders[0] !== old.id ||
              !matchesPlan(tasks, old, entry.supersedes)
            )
              throw new StaleImportPlan(entry.sourceId);
          } else if (holders.length > 0) throw new StaleImportPlan(entry.sourceId);
          const goal = goalOf(entry, ctx.fence);
          const record = tasks.create({
            id: ctx.newId(),
            // A passive wait is an operation: no crewmate can be started on it, so only the
            // tracker's finish or the captain's waiver ends it, never an ordinary Start.
            kind: passive ? "operation" : "work",
            title: entry.title,
            ...briefOf(goal),
            repoId: ctx.repoId,
            ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
            ...(ctx.parentId ? { parentId: ctx.parentId } : {}),
            // A replaced task's waits move over first, with their writers; the planned ones follow.
            ...(old
              ? {}
              : { blockedBy: waits.filter((t) => t.status !== "done").map((t) => t.id) }),
            startPolicy: passive ? "on-request" : "when-ready",
            ...(passive ? { gate: { kind: "captain" as const, reason: WAIT_REASON } } : {}),
            actor: "host",
          });
          if (old) {
            retire(tasks, old, record);
            const present = new Set(tasks.graph.waitingOn(record.id).map((t) => t.id));
            for (const blocker of waits)
              if (blocker.status !== "done" && !present.has(blocker.id))
                try {
                  tasks.graph.link(blocker.id, record.id, "blocks", "host");
                } catch (caught) {
                  // The moved waits and the planned ones close a cycle: the approval did not cover that.
                  if (caught instanceof TaskGraphRefusal)
                    throw new StaleImportPlan(
                      entry.sourceId,
                      // i18n-exempt: refusal served to the agent that shows the preview
                      `the tracker's wait of ${record.key} on ${blocker.key} closes a cycle with the waits kept from ${old.key}, which ${record.key} replaces.`,
                    );
                  throw caught;
                }
          }
          surviving.push({ entry, record, waits });
          tasks.replaceMarkers(record.id, markersFor(tasks, record.id, entry), "host");
          taskOf.set(entry.sourceId, record);
          result.created.push({ sourceId: entry.sourceId, task: record.key });
          continue;
        }
        const have = tasks.resolve(entry.filed?.task ?? "") as TaskRecord;
        if (!entry.filed || !matchesPlan(tasks, have, entry.filed))
          throw new StaleImportPlan(entry.sourceId);
        taskOf.set(entry.sourceId, have);
        if (entry.filed.closed) continue;
        surviving.push({ entry, record: have, waits });
        if (entry.action !== "update") continue;
        // An operation takes no field edit; its words stay as filed and its markers carry the new state.
        if (!passive)
          tasks.updateFields(
            have.id,
            { title: entry.title, goal: goalOf(entry, ctx.fence) },
            "host",
          );
        // Missing waits are linked; a wait the tracker no longer shows is kept and reported, never unlinked.
        const linked = new Set(tasks.graph.waitingOn(have.id).map((t) => t.id));
        for (const blocker of waits)
          if (blocker.status !== "done" && !linked.has(blocker.id))
            tasks.graph.link(blocker.id, have.id, "blocks", "host");
        tasks.replaceMarkers(have.id, markersFor(tasks, have.id, entry), "host");
        result.updated.push({ sourceId: entry.sourceId, task: have.key });
      }
      for (const { sourceId, task, filed } of plan.release) {
        const record = tasks.resolve(task);
        if (!record || record.status !== "open" || !matchesPlan(tasks, record, filed))
          throw new StaleImportPlan(sourceId);
        tasks.close(record.id, {
          status: "done",
          reason: "finished",
          actor: "host",
          // i18n-exempt: close line saved on a task the import files
          text: "The tracker shows this work done, or you chose to proceed anyway.",
        });
        result.released.push({ sourceId, task: record.key });
      }
      // Read from the graph as it ends, after every replacement moved its waits.
      for (const { entry, record, waits } of surviving) keepAmbiguous(entry, record, waits);
    },
    () => {},
  );
  return result;
}

/**
 * Takes an older task out of the import under the same identity. It keeps its
 * history and loses its identity; every wait on it moves to the new task as it
 * was (its writer and close hold), so a wait someone else added is not lost.
 */
function retire(tasks: TaskService, old: TaskRecord, now: TaskRecord): void {
  // The graph owner's replaced-by link moves the live waits both ways, with each one's writer,
  // close hold and declared merge requirement: waiters of the old task and its own prerequisites.
  tasks.graph.link(old.id, now.id, "replaced-by", "host");
  // The owner leaves a wait whose move it refuses (a cycle) on the old row, which would stay blocked
  // after it is dropped; the approval did not cover losing that wait, so the whole write stops.
  // A dropped prerequisite still stops a start and the owner does not move it, so it counts too.
  const live = (id: string) => {
    const r = tasks.get(id);
    return !!r && r.status !== "done" && r.status !== "dropped" && !TaskService.isDeliveryChild(r);
  };
  const prerequisites = tasks.graph
    .waitingOn(old.id)
    .filter((t) => t.id !== now.id && !TaskService.isDeliveryChild(t));
  const dependents = tasks.graph
    .linksFrom(old.id)
    .filter((l) => l.type === "blocks" && l.toId !== now.id && live(l.toId));
  if (prerequisites.length > 0 || dependents.length > 0) {
    const first = prerequisites[0];
    const named = first
      ? // i18n-exempt: refusal served to the agent that shows the preview
        `${old.key} still waits on ${first.key}${first.status === "dropped" ? ", which was dropped and still holds it," : ""}`
      : // i18n-exempt: refusal served to the agent that shows the preview
        `${tasks.get(dependents[0]!.toId)?.key ?? "a task"} still waits on ${old.key}`;
    throw new StaleImportPlan(
      old.key,
      // i18n-exempt: refusal served to the agent that shows the preview
      `${named} and that wait cannot move to ${now.key}, which replaces ${old.key} (it would close a cycle or its prerequisite is dropped).`,
    );
  }
  // The identity ends but the title's provenance stays: a retired title is still the tracker's words.
  tasks.replaceMarkers(
    old.id,
    [
      ...tasks.markersOf(old.id).filter((m) => !IDENTITY.some((p) => m.startsWith(p))),
      ...tasks
        .markersOf(old.id)
        .filter((m) => m.startsWith(IDENTITY_MARKER))
        .map((m) => `${RETIRED_MARKER}${m.slice(IDENTITY_MARKER.length)}`),
    ],
    "host",
  );
  if (old.status === "open")
    tasks.close(old.id, {
      status: "dropped",
      reason: "discarded",
      actor: "host",
      // i18n-exempt: close line saved on a task the import files
      text: "A re-import replaced this task with a new one for the same tracker issue.",
    });
}

function isImportTask(tasks: TaskService, id: string): boolean {
  return tasks.markersOf(id).some((m) => m.startsWith(ROLE_MARKER));
}
