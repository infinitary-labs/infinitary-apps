import { said } from "@shared/i18n/said";
import type { TaskService } from "../tasks/taskService";
import { type KeptWork, keptWorkSaid } from "../workspace/workspaceService";
import { type CopyRetirement, CopyStays } from "./copies";

/** What a closed task's copy retirement keeps in step on the task record. */
export type CopyCloseRecord = Pick<TaskService, "get" | "note"> & {
  placement: Pick<TaskService["placement"], "markWorkspaceRemoved" | "releasePlacement">;
};

export type ClosedCopy =
  | { outcome: "removed" }
  /** It stays and `reason` says why, `why` as in `CopyRetirement`; the record still names it. */
  | { outcome: "kept"; reason: string; why?: keyof typeof KEPT_NOTES }
  /** The record no longer names a copy: another close removed it meanwhile. */
  | { outcome: "none" };

/** What a copy that stays is told as, beside `recordNoteHostCopyKept` for work that was not saved. */
const KEPT_NOTES = {
  blocked: "recordNoteHostCopyStays",
  replaced: "recordNoteHostCopyReplaced",
} as const;

/**
 * A closed task's working copy goes by the one rule (`retireCopy`, through
 * `retire`) wherever it is, and the task record follows the same way on
 * every computer: removed, with a quiet note naming what was saved first;
 * kept, with a feed line unless `noteKept` is false. `discard`, the
 * person's own discard, removes a copy the rule kept, and one that cannot be
 * removed (`CopyStays`) stays kept on the record. `there` names the
 * computer that runs work holding it, which the note names and whose
 * placement ends with its copy.
 */
export async function retireClosedCopy(
  tasks: CopyCloseRecord,
  taskId: string,
  retire: () => Promise<CopyRetirement>,
  options: {
    discard?: () => Promise<void>;
    noteKept?: boolean;
    there?: { deviceId: string; name: string };
  } = {},
): Promise<ClosedCopy> {
  const retired = await retire();
  if (retired.outcome !== "removed") {
    let kept: Extract<ClosedCopy, { outcome: "kept" }> =
      retired.outcome === "kept"
        ? retired
        : // i18n-exempt: a reason kept in the note's data and the log, never drawn
          { outcome: "kept", reason: "its work has nowhere at the home to be kept" };
    if (options.discard) {
      const stays = await options.discard().then(
        () => null,
        (caught: unknown) => {
          if (caught instanceof CopyStays) return caught.message;
          throw caught;
        },
      );
      if (stays === null) {
        releaseThere(tasks, taskId, options.there);
        tasks.placement.markWorkspaceRemoved(taskId);
        return { outcome: "removed" };
      }
      kept = { outcome: "kept", reason: stays, why: "blocked" };
    }
    // Git was awaited: a concurrent close may have removed it meanwhile.
    if (tasks.get(taskId)?.workspaceState !== "present") return { outcome: "none" };
    if (options.noteKept !== false)
      tasks.note(taskId, said(kept.why ? KEPT_NOTES[kept.why] : "recordNoteHostCopyKept"), {
        news: true,
        feed: true,
        data: { kept: true, reason: kept.reason },
      });
    return kept;
  }
  releaseThere(tasks, taskId, options.there);
  const record = tasks.get(taskId);
  if (record?.workspaceState === "present") tasks.placement.markWorkspaceRemoved(taskId);
  if (retired.kept) noteSaved(tasks, taskId, retired.kept, options.there);
  return { outcome: "removed" };
}

/** A copy there that goes ends the task's placement on that computer with it. */
function releaseThere(
  tasks: CopyCloseRecord,
  taskId: string,
  there: { deviceId: string; name: string } | undefined,
): void {
  const placement = tasks.get(taskId)?.placement;
  if (there && placement)
    tasks.placement.releasePlacement(taskId, placement.snapshot.orderId, "ended");
}

function noteSaved(
  tasks: CopyCloseRecord,
  taskId: string,
  kept: KeptWork,
  there: { deviceId: string; name: string } | undefined,
): void {
  const saved = keptWorkSaid(kept);
  tasks.note(
    taskId,
    there
      ? said("recordNoteHostCopyRemovedThere", { computer: there.name, saved })
      : said("recordNoteHostCopyRemoved", { saved }),
    { news: false, data: { saved: kept, ...(there ? { device: there.deviceId } : {}) } },
  );
}
