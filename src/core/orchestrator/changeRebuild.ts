import type { RebuildDeclaration } from "@shared/checkRepair";
import { branchWorkGoesInto } from "@shared/workingBranch";
import { appTool } from "../axi/appToolWords";
import type { TaskRecord } from "../storage/taskRecords";
import { git } from "../workspace/git";
import { branchNameRefusal } from "../workspace/taskBranches";
import { currentCarefulApproval } from "./carefulRepair";
import { type ChangeContext, type ChangeDeliveryOptions, numberLabel } from "./changeContext";
import { standingAuthorization } from "./mergeAuthorization";

/**
 * The branch the task's working copy has checked out, read where the task
 * runs: on a computer that runs work, what that computer reports, and the
 * task's own branch when it cannot say; here, the folder's own checkout.
 * Undefined for a detached checkout or a task with no working copy.
 */
export async function checkedOutBranch(
  options: Pick<ChangeDeliveryOptions, "checkedOut">,
  record: TaskRecord,
): Promise<string | undefined> {
  if (record.deviceId) {
    const there = await options.checkedOut?.(record.id);
    return there ? (there.branch ?? undefined) : record.branch;
  }
  if (!record.worktreeDir) return undefined;
  const branch = (
    await git(record.worktreeDir, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")
  ).trim();
  return branch && branch !== "HEAD" ? branch : undefined;
}

// i18n-exempt: every answer below is served to the crewmate in check_change's answer, never shown to a person
export const REBUILD_WORDS = {
  beside: (fields: readonly string[]) =>
    `Rebuild declaration refused: send rebuild on its own, not beside ${fields.join(", ")}. Nothing moved.`,
  same: (branch: string) =>
    `Rebuild declaration refused: ${branch} is already this task's change. Nothing moved.`,
  notCheckedOut: (branch: string, checkedOut: string | undefined) =>
    `Rebuild declaration refused: the working copy has ${checkedOut ? checkedOut : "no branch"} checked out, not ${branch}. Only the branch the working copy has checked out can become the task's change: check out ${branch}, then declare again. Nothing moved.`,
  workGoesInto: (branch: string) =>
    `Rebuild declaration refused: ${branch} is the branch this task's work goes into, never its change. Make a branch of your own for the rebuild, then declare it. Nothing moved.`,
  another: (branch: string) =>
    `Rebuild declaration refused: ${branch} is another task's branch. Make a branch of your own for the rebuild, then declare it. Nothing moved.`,
  selected: (own: string) =>
    `Rebuild declaration refused: another pull request is this task's current change. Make the task's own change current with ${appTool("check_change")} change first, then declare the rebuild. ${own} stays the task's own branch until then. Nothing moved.`,
  ownRequest: (label: string, branch: string) =>
    `Rebuild declaration refused: ${label} is open for the task's branch ${branch}, and a pull request keeps its branch. Push the rebuilt work to ${branch} instead, for example with git push --force-with-lease origin HEAD:${branch}. Nothing moved.`,
  approved: (branch: string) =>
    `Rebuild declaration refused: the captain's merge approval stands on ${branch}, and the move would leave it naming a branch that is no longer the task's. Deliver the approved version, or report the rebuild to the first mate, who can end the approval. Nothing moved.`,
  moved: (from: string, head: string | undefined, to: string) =>
    `Moved this task's change from ${from} to ${to}. ${from} is not deleted${head ? `, and its tip ${head.slice(0, 12)} is kept on the task's record` : ""}. Readings, the merge card, the batch and the review now follow ${to}; its reading follows.`,
  timeline: (from: string, head: string | undefined, to: string) =>
    `The builder rebuilt the work on ${to}, which is now this task's change; ${from}${head ? ` (at ${head.slice(0, 7)})` : ""} is kept.`,
  /** The reading's own line, when the working copy has another branch checked out than the one it read. */
  elsewhere: (checkedOut: string, own: string) =>
    `Note: the working copy has ${checkedOut} checked out, but this reading is of the task's change, ${own}. If you rebuilt this task's work on ${checkedOut}, declare it with ${appTool("check_change")} rebuild, which makes it the task's change; a branch you only checked out to deliver someone else's change needs nothing.`,
} as const;

/**
 * The builder's rebuild declaration (docs/forge.md, "A rebuild on a new
 * branch"): the branch its working copy has checked out becomes the task's
 * own branch. Answers the refusal in words, or the moved line. Only the
 * record moves: no branch is pushed, renamed or deleted.
 */
export async function declareRebuild(
  context: ChangeContext,
  taskId: string,
  declaration: RebuildDeclaration,
): Promise<{ refused: string } | { moved: string }> {
  const options = context.options;
  const branch = declaration.branch.trim();
  const located = context.locate(taskId, "check", "own");
  if ("said" in located) return { refused: located.said };
  const { record, forge, repo } = located;
  const own = record.branch;
  const named = branchNameRefusal(branch);
  if (named) return { refused: `Rebuild declaration refused: ${named} Nothing moved.` };
  if (branch === own) return { refused: REBUILD_WORDS.same(branch) };
  if (record.delivery?.checkTarget) return { refused: REBUILD_WORDS.selected(own) };
  const checkedOut = await checkedOutBranch(options, record).catch(() => undefined);
  if (checkedOut !== branch) return { refused: REBUILD_WORDS.notCheckedOut(branch, checkedOut) };
  const into =
    (repo && branchWorkGoesInto(record, repo)) ??
    (await forge.defaultBranch().catch(() => undefined));
  if (branch === into) return { refused: REBUILD_WORDS.workGoesInto(branch) };
  if (options.tasks.starts.branchSavedByAnother(record.repoId, branch, record.id))
    return { refused: REBUILD_WORDS.another(branch) };
  const ownRequest =
    options.tasks.changeFor(record.id)?.handle?.number ?? record.delivery?.prNumber;
  if (ownRequest !== undefined)
    return { refused: REBUILD_WORDS.ownRequest(numberLabel(forge, ownRequest), own) };
  if (standingAuthorization(record.delivery) || currentCarefulApproval(record))
    return { refused: REBUILD_WORDS.approved(own) };
  // The old tip as the project holds it, else the last one a reading saw.
  const formerHead =
    (await forge.branchHead?.(own).catch(() => undefined)) ?? record.delivery?.headSha;
  options.tasks.delivery.moveOwnBranch(record.id, {
    to: branch,
    ...(formerHead ? { formerHead } : {}),
    text: REBUILD_WORDS.timeline(own, formerHead, branch),
  });
  return { moved: REBUILD_WORDS.moved(own, formerHead, branch) };
}
