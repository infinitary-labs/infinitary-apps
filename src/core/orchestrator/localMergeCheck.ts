import { branchWorkGoesInto } from "@shared/workingBranch";
import { git } from "../workspace/git";
import {
  checkLocalMergeTree,
  LocalMergeConflict,
  landingBranch,
  sentLanding,
} from "../workspace/localLand";
import type { ChangeContext, ChangeDeliveryOptions } from "./changeContext";

/**
 * Refuses a version that conflicts with the branch its work merges into here,
 * once the computer its working copy is on was sent that branch. The branch
 * the version is on is already here (`ChangePublication.presentationHead`).
 */
export async function checkLocalMerge(
  options: Pick<ChangeDeliveryOptions, "tasks" | "repos" | "sendLandingBranch">,
  context: Pick<ChangeContext, "projectDir">,
  taskId: string,
  head: string,
): Promise<void> {
  const record = options.tasks.get(taskId);
  if (!record?.branch) return;
  const sent = () => sentLanding(() => options.sendLandingBranch?.(taskId));
  const previous = record.delivery?.localConflict;
  if (previous?.head === head) throw new LocalMergeConflict(previous, await sent());
  const repo = record.repoId ? options.repos.get(record.repoId) : undefined;
  const dir = context.projectDir(record.repoId, record.repoDir);
  const into = await landingBranch(dir, branchWorkGoesInto(record, repo));
  if (!into) throw new Error("Check out the landing branch before showing the merge card.");
  const target = await git(dir, ["rev-parse", `refs/heads/${into}^{commit}`]);
  try {
    await checkLocalMergeTree(dir, into, target, head);
  } catch (caught) {
    if (!(caught instanceof LocalMergeConflict)) throw caught;
    throw new LocalMergeConflict(caught.clash, await sent());
  }
}
