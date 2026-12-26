import { batchBaseCarries } from "../batches/line";
import type { Forge } from "../forge";
import type { CarefulApproval, MergeAuthorization, TaskRecord } from "../storage/taskRecords";
import type { ChangeContext, Located } from "./changeContext";
import { publicationRepo } from "./publicationRepo";
import { approvedWhere } from "./stackApproval";

type At = Pick<Located, "record" | "repo" | "forge" | "dir" | "elsewhere">;
type ApprovedAt = { [Key in "record" | "repo" | "forge"]: NonNullable<At[Key]> };

/**
 * Why a repair of an approved change may not sit on `newBase`, in words its
 * crewmate reads, or undefined when it may (docs/delivery-rigor.md,
 * "Repairs"): at any rigor, the work under it goes into the branch the change
 * merges into on an approval of its own. It is a commit of that branch, a
 * batch version whose changes still go in (`batchBaseCarries`), or another
 * task's version that a merge approval puts into that same branch, since a
 * crewmate may move its branch onto one by itself (INF-18671). A repair's
 * paths are read from its new base, so any other work under it would merge
 * unnamed, under an approval that never covered it (INF-18695).
 *
 * `target` is where a Careful approval of the change merges it, when it has one.
 */
export async function repairBaseRefusal(
  context: ChangeContext,
  at: At,
  newBase: string,
  target?: CarefulApproval["target"],
): Promise<string | undefined> {
  const { record, repo, forge, dir, elsewhere } = at;
  let into =
    target?.base ?? record.delivery?.checkTarget?.base ?? record.delivery?.prBase ?? undefined;
  try {
    into ??= await context.workBranch(repo, forge, record);
    if (repo && (await approvedInto(context, { record, repo, forge }, into, newBase)))
      return undefined;
    if ((await forge.branchHead?.(into).catch(() => undefined)) === newBase) return undefined;
    // The default branch moves while a repair is checked, so any commit it holds stands.
    if (await context.branchHolds(dir, elsewhere ? undefined : record, forge, into, newBase))
      return undefined;
  } catch (caught) {
    const why = caught instanceof Error ? caught.message : String(caught);
    // i18n-exempt: tool refusal served only to the crewmate
    return `the host could not read whether ${newBase} is on ${into ?? "the branch this change merges into"} where the project lives (${why}). Declare it again; report it if the reading keeps failing.`;
  }
  // i18n-exempt: tool refusal served only to the crewmate
  return `the approval cannot move onto ${newBase}, since work under it is not approved to go into ${into} and would merge with this change. newBase must be a commit of ${into}, a batch version this change's record names whose changes are still approved, or a version of another task that its own merge approval covers for ${into}. Bring only your own commits onto one of those and declare that push, or wait until that version is approved. If this change should carry that work itself, declare changed-work and put up a new merge card.`;
}

/** Whether merge approvals of other tasks put the work under `newBase` into `into`, as the record says. */
async function approvedInto(
  context: ChangeContext,
  at: ApprovedAt,
  into: string,
  newBase: string,
): Promise<boolean> {
  const { record, repo, forge } = at;
  if (await goesInto(context, at, into, newBase)) return true;
  const batch = context.options.repos.get(repo.id)?.batch;
  const carried = batch && batchBaseCarries(batch, record.id, newBase);
  // The project's batches merge into its own working branch alone.
  if (
    !carried ||
    publicationRepo(record, repo).origin !== repo.origin ||
    (await context.workBranch(repo, forge)) !== into
  )
    return false;
  for (const { taskId, head } of carried)
    if (!(await goesInto(context, at, into, head, taskId))) return false;
  return true;
}

/** Whether a merge approval of another task, `by` when named, puts its `version` into `into`. */
async function goesInto(
  context: ChangeContext,
  { record, repo, forge }: ApprovedAt,
  into: string,
  version: string,
  by?: string,
): Promise<boolean> {
  const place = publicationRepo(record, repo);
  for (const { task, approval } of context.options.tasks.graph.approvedBy(
    { id: record.id, repoId: repo.id },
    version,
  ))
    if (
      (by === undefined || task.id === by) &&
      approvedWhere(approval, place) === true &&
      (await approvedBranch(context, task, approval, repo, forge)) === into
    )
      return true;
  return false;
}

/**
 * The branch a task's merge approval puts its work into: the reviewed
 * request's own base, else that of the change the approval names by branch
 * and number. A branch's row follows its newest request, and an earlier one
 * keeps a row of its own only once it merged (`ChangeStore.keepEarlier`), so
 * a row under another number says nothing about this approval. Undefined
 * when no record says.
 */
async function approvedBranch(
  context: ChangeContext,
  task: TaskRecord,
  approval: MergeAuthorization,
  repo: ApprovedAt["repo"],
  forge: Forge,
): Promise<string | undefined> {
  if (approval.review) return approval.review.base;
  const { repoId, branch, prNumber } = approval.target;
  const change = context.options.tasks
    .changesFor(task.id)
    .find(
      (item) =>
        item.repoId === repoId && item.head.branch === branch && item.handle?.number === prNumber,
    );
  if (!change || change.base) return change?.base ?? undefined;
  // A pushed branch with no request of its own goes where the task's work goes.
  return prNumber === undefined ? context.workBranch(repo, forge, task) : undefined;
}
