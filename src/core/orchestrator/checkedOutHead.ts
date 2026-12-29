import { existsSync } from "node:fs";
import { UNPUSHED_LIMIT } from "@shared/workCopies";
import type { CrewMachines } from "../placed/crewMachines";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { git, unpushedPast } from "../workspace/git";
import type { WorkspaceService } from "../workspace/workspaceService";
import { workspaceOf } from "./taskClose";

/**
 * Whether something else stands, or nothing does, where the record names the
 * task's working copy here (`WorkspaceService.lostCopy`). It may be another
 * tool's worktree of the same project, whose commit and branch git reads like
 * the task's own, so each reader of what a copy has checked out asks this
 * first and reads nothing in a lost one; a start reads the copy it just made.
 */
export async function copyIsLost(
  workspace: Pick<WorkspaceService, "lostCopy"> | undefined,
  record: TaskRecord,
): Promise<boolean> {
  return (await workspace?.lostCopy(workspaceOf(record))) === true;
}

/**
 * The commit a task's working copy has checked out, read where it lives:
 * the version its crewmate committed, as a story reads it (INF-2490). A
 * crewmate that commits on another branch it checked out, and pushes that
 * to the task's branch where the project lives, leaves the task's own
 * branch behind, so a review or a proof read there judges a version nobody
 * built. Undefined where nothing answers, such as a computer on an older
 * contract or a lost copy (`copyIsLost`), and the caller reads the task's
 * branch.
 */
export async function checkedOutHead(
  options: {
    machines?: Pick<CrewMachines, "checkedOut">;
    workspace: Pick<WorkspaceService, "branchHead" | "lostCopy">;
  },
  record: TaskRecord,
): Promise<string | undefined> {
  if (record.deviceId) return (await options.machines?.checkedOut(record.id))?.head;
  if (!record.worktreeDir || (await copyIsLost(options.workspace, record))) return undefined;
  return (await options.workspace.branchHead(record.worktreeDir, "HEAD")) ?? undefined;
}

/** What reads the commits a working copy holds: the computers tasks run on, and where the copies here are. */
export type CopyReads = {
  machines?: Pick<CrewMachines, "unpushed">;
  workspace: Pick<WorkspaceService, "lostCopy"> | undefined;
};

/** How many of a branch's unpushed commits the record keeps by id (`TaskDelivery.unpushed`). */
export const UNPUSHED_COMMITS_KEPT = UNPUSHED_LIMIT;

/**
 * The commits a task's working copy holds past `pushed`, by default the
 * version where the project lives (INF-7438), read with git where the
 * working copy lives: on this computer, or asked of the computer it runs
 * on (INF-8206). Undefined when nothing is ahead. Null when nothing can say:
 * the computer there, as one on an older contract, out of reach or failing
 * the read cannot; a lost copy here (`copyIsLost`); or git here, failing to
 * read the checkout or to compare it with the pushed version. The caller
 * then keeps what it last read, since a home reading before its paired
 * connection is back would otherwise end a merge card's `tip` hold.
 * Where there is nothing to ask it answers `unread`, undefined by default,
 * which a caller that must tell it from nothing ahead gives a value of its
 * own: this computer has no folder for the copy, or the task's checks follow
 * another change it selected (`checkTarget`), since `headSha` is then that
 * change's version, which the task's own commits never push to, so a hold
 * would never clear.
 */
export async function unpushedCommits<Unread extends string | null | undefined = undefined>(
  record: TaskRecord,
  pushed = record.delivery?.headSha,
  { machines, workspace }: CopyReads,
  unread?: Unread,
): Promise<NonNullable<TaskRecord["delivery"]>["unpushed"] | null | Unread> {
  if (record.delivery?.checkTarget || !pushed) return unread;
  if (record.deviceId) {
    const asked = machines?.unpushed?.(record.id, pushed);
    const there = asked ? await asked.catch(() => null) : null;
    return there === null ? null : there && { pushed, ...there };
  }
  if (await copyIsLost(workspace, record)) return null;
  const dir = record.worktreeDir;
  if (!dir || !existsSync(dir)) return unread;
  const head = await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(
    () => "",
  );
  if (!head) return null;
  const ahead = await unpushedPast(dir, pushed, head);
  return ahead && { pushed, ...ahead };
}

/**
 * Saves a task's unpushed commits as the check watch reads them after each
 * turn (`TaskDelivery.unpushed`). A read nothing can answer saves nothing, so
 * the reading a merge card's `tip` hold stands on outlasts a paired computer
 * out of reach for a moment (INF-8206), a lost copy and a git read that fails.
 */
export async function recordUnpushed(
  tasks: Pick<TaskService, "get" | "delivery">,
  taskId: string,
  reads: CopyReads,
): Promise<void> {
  const record = tasks.get(taskId);
  if (!record || TaskService.isClosed(record)) return;
  const unpushed = await unpushedCommits(record, undefined, reads);
  if (unpushed === null || (!unpushed && !record.delivery?.unpushed)) return;
  tasks.delivery.recordChangeEvidence(taskId, { unpushed });
}

/**
 * Saves a local-only task's committed tip as the check watch reads it after
 * each turn (`TaskDelivery.localTip`, #483), read where the working copy
 * lives as a story reads it. Written only when the tip moved, so `at` is
 * when the tip was first read at that commit. A working copy that cannot
 * answer saves nothing, so the last reading stands.
 */
export async function recordLocalTip(
  options: {
    tasks: Pick<TaskService, "get" | "delivery">;
    machines?: Pick<CrewMachines, "checkedOut">;
    workspace: Pick<WorkspaceService, "branchHead" | "lostCopy">;
  },
  taskId: string,
  now: number,
): Promise<void> {
  const record = options.tasks.get(taskId);
  if (!record || TaskService.isClosed(record)) return;
  const head = await checkedOutHead(options, record);
  if (!head || record.delivery?.localTip?.head === head) return;
  options.tasks.delivery.recordChangeEvidence(taskId, { localTip: { head, at: now } });
}

/**
 * The branch a task's working copy has checked out where it lives, when
 * that is not the task's own: the branch its crewmate committed on, as a
 * story follows it (INF-2490). A successor handed the task's own branch
 * then starts from work nobody built. Undefined on the task's own branch,
 * on a detached checkout, or where nothing answers, as a computer on an
 * older contract or a lost copy (`copyIsLost`) does: the caller hands on the
 * task's own branch, as a story does then.
 */
export async function otherCheckedOutBranch(
  options: {
    machines?: Pick<CrewMachines, "checkedOut">;
    workspace: Pick<WorkspaceService, "lostCopy">;
  },
  record: TaskRecord,
): Promise<string | undefined> {
  const dir = record.worktreeDir;
  const branch = record.deviceId
    ? (await options.machines?.checkedOut(record.id))?.branch
    : dir && existsSync(dir) && !(await copyIsLost(options.workspace, record))
      ? await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => undefined)
      : undefined;
  return branch && branch !== record.branch ? branch : undefined;
}
