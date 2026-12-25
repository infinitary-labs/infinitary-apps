import { git } from "../workspace/git";
import type { BatchBranchVersion } from "./branchVersions";

/**
 * The recorded versions carrying other changes that `head` holds and none of
 * `without` does, nearest first: what a change's branch still has of batches,
 * open or ended, beside its own work. A version whose changes the record
 * cannot say is among them; one that carried only `taskId`'s own is not.
 */
export async function versionsUnder(input: {
  repoDir: string;
  taskId: string;
  head: string;
  versions: readonly BatchBranchVersion[];
  /** The default branch, and each version the change's difference already leaves out. */
  without: readonly (string | undefined)[];
}): Promise<BatchBranchVersion[]> {
  const named = new Map(
    input.versions
      .filter(
        ({ members }) =>
          members.length === 0 || members.some((member) => member.taskId !== input.taskId),
      )
      .map((version) => [version.head, version]),
  );
  if (named.size === 0) return [];
  // Every descendant comes before what it holds, so the first match holds the others on its line.
  const commits = await git(input.repoDir, [
    "rev-list",
    "--topo-order",
    input.head,
    ...input.without.flatMap((version) => (version ? [`^${version}`] : [])),
  ]);
  return commits.split("\n").flatMap((commit) => named.get(commit) ?? []);
}

/**
 * The version among `under` whose work a difference read from `on` would
 * bring back, as where a crewmate merged one batch version into a branch
 * built on another: one that carried another change which neither `on` has at
 * that version nor `stands`, or whose changes the record cannot say. A
 * version `on` was built on is never one, since `on` names its changes too.
 */
export function departedBeside(input: {
  taskId: string;
  under: readonly BatchBranchVersion[];
  on: BatchBranchVersion;
  stands: (carried: BatchBranchVersion["members"][number]) => boolean;
}): BatchBranchVersion | undefined {
  const { on } = input;
  const inOn = new Set(on.members.map((member) => `${member.taskId} ${member.head}`));
  return input.under.find(
    ({ head, members }) =>
      head !== on.head &&
      (members.length === 0 ||
        members.some(
          (carried) =>
            carried.taskId !== input.taskId &&
            !input.stands(carried) &&
            !inOn.has(`${carried.taskId} ${carried.head}`),
        )),
  );
}
