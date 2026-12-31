import type { BatchChange } from "@shared/batches";
import type { BatchBranchVersion } from "./branchVersions";
import { baseOf, type CombineInput, contains, headHere } from "./combine";
import { type OwnWorkFacts, type OwnWorkRead, ownWorkOf } from "./ownWork";
import { fetchDefault, fetchedCommit, unread } from "./stackReplay";

const DEFAULT_REF = "refs/infinitary/batch/own-work-default";
const STACK_REF = "refs/infinitary/batch/own-work-stack";

export type LineWorkInput = Pick<CombineInput, "repoDir" | "remote" | "timeoutMs" | "mergedBase"> &
  Pick<
    OwnWorkFacts,
    "on" | "parentVersions" | "approved" | "stands" | "regenerates" | "versions"
  > & {
    /** The branch work goes into, by its name where the project lives. */
    defaultBranch: string;
    change: BatchChange;
    /** The version of the change it was built on (`after`) that goes ahead of it, or that merged. */
    parent?: { head: string; merged: boolean };
  };

/**
 * A change's own work before any batch carries it, read as the combine reads it (`ownWorkOf`):
 * `untold` where it cannot be told, which nothing but a new version answers. Undefined where only
 * a combine can say, as for a version built on an earlier one of the change under it, which may
 * stand as a verified replay by then. Null when its branch is gone or elsewhere or the branch work
 * goes into cannot be read now, so it is read again.
 */
export async function lineWork(input: LineWorkInput): Promise<OwnWorkRead | undefined | null> {
  const { repoDir, change, defaultBranch, parent } = input;
  const { taskId, branch, head } = change;
  const where = {
    repoDir,
    ...(input.remote ? { remote: input.remote } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  };
  if (!(await headHere({ ...where, branch, head }))) return null;
  const main = await fetchDefault({ ...where, defaultBranch, ref: DEFAULT_REF }).catch(unread);
  if (!main) return null;
  let on: BatchBranchVersion | undefined = input.on;
  if (on && (await contains(repoDir, main, on.head))) on = undefined;
  if (on && !(await contains(repoDir, head, on.head))) return undefined;
  let stackedOn: string | undefined;
  if (change.base && !change.after) {
    const ref = `refs/heads/${change.base}`;
    const { remote = "origin", timeoutMs } = input;
    const stack = await fetchedCommit({ repoDir, remote, ref, into: STACK_REF, timeoutMs });
    if (stack === null) return undefined;
    stackedOn = stack;
  }
  let from: OwnWorkFacts["parent"];
  // The parent's version, where the branch does not hold it: only a batch version stands in for it.
  let standsIn: { taskId: string; head: string } | undefined;
  if (change.after && !parent) return undefined;
  if (change.after && parent) {
    const based = await baseOf(input, change, parent.head, parent.merged, main);
    const under = { taskId: change.after, head: parent.head };
    if (based === "own") from = under;
    else if (based !== "whole") standsIn = under;
  }
  const { versions, parentVersions, approved, stands, regenerates } = input;
  if (on && standsIn && !carriesAt(on, standsIn)) return undefined;
  const read = await ownWorkOf({
    ...{ repoDir, taskId, head, main, versions, stands },
    ...(on ? { on } : {}),
    ...(from ? { parent: from } : {}),
    ...(stackedOn ? { stackedOn } : {}),
    ...(parent ? { parentVersions: parentVersions ?? [] } : {}),
    ...(approved ? { approved } : {}),
    ...(regenerates ? { regenerates } : {}),
  });
  return standsIn && !carriesAt(read.work.on, standsIn) ? undefined : read;
}

const carriesAt = (
  on: Pick<BatchBranchVersion, "members"> | undefined,
  { taskId, head }: { taskId: string; head: string },
): boolean => !!on?.members.some((member) => member.taskId === taskId && member.head === head);
