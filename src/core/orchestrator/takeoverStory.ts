import type { ChangePresentationRecord } from "@shared/changePresentation";
import { branchStories, storyKeptFor } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { sameWorkLineage } from "../tasks/alreadyAllowed";

/**
 * The story a task takes on when it carries on another task's work on that
 * task's open pull request: the publication the nearest earlier task wrote
 * to request `number` from `branch` in the same project, with no revision
 * of its own, so the task's first story replaces it where it stands. The
 * earlier tasks are the work this one was handed (`sameWorkLineage`).
 *
 * Only a closed task's settled write carries. An earlier task still open
 * can publish again over the story this task writes, and a write still
 * sending or uncertain may have changed the description, so either keeps
 * the request refused as predating saved stories, as for any task with no
 * story there. The nearest task with a write to the request decides; an
 * older one behind it is never read past it.
 */
export function takenOverStory(
  tasks: Parameters<typeof sameWorkLineage>[0],
  record: TaskRecord,
  request: { branch: string; number: number },
): ChangePresentationRecord | undefined {
  if (!record.repoId) return undefined;
  for (const earlier of sameWorkLineage(tasks, record).slice(1)) {
    if (earlier.repoId !== record.repoId) continue;
    // `branchStories` leaves out a fork review's ledger, whose number is
    // the contributor's request, not one opened from this branch.
    const ledger = storyKeptFor(branchStories(earlier.delivery, earlier.branch, request.branch), {
      number: request.number,
    });
    if (!ledger) continue;
    const closed = earlier.status === "done" || earlier.status === "dropped";
    const settled = !ledger.publication || ledger.publication.state === "confirmed";
    if (!closed || !settled || (!ledger.published && !ledger.reconciled)) return undefined;
    const { publication, published, reconciled, pipelineRecord } = ledger;
    return {
      branch: request.branch,
      revisions: [],
      receipts: [],
      ...(publication ? { publication } : {}),
      ...(published ? { published } : {}),
      ...(reconciled ? { reconciled } : {}),
      ...(pipelineRecord ? { pipelineRecord } : {}),
    };
  }
  return undefined;
}
