import { type ReadTaskPushBranches, taskPushBranchesSchema } from "@shared/gitPush";
import type { WorkInvokeChannel } from "@shared/ipc";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { WorkingCopies } from "./workingCopies";

const GIT_PUSH_BRANCHES = contractChange("git-push-branches");
const HOME_READ_MS = 5_000;

type HelperGitPushOptions = {
  copies: Pick<WorkingCopies, "branchOf" | "workingBranchesOf">;
  ask: (channel: WorkInvokeChannel, args: unknown, signal: AbortSignal) => Promise<unknown>;
  homeChanges: () => readonly string[] | null | undefined;
  taskStay: (task: string) => number | undefined;
};

export function helperGitPushBranches({
  copies,
  ask,
  homeChanges,
  taskStay,
}: HelperGitPushOptions): ReadTaskPushBranches {
  return async (task, destination) => {
    const changes = homeChanges();
    if (!changes) throw new Error("This computer has not heard which contract the home serves.");
    const working = await copies.workingBranchesOf(destination.host, destination.repository);
    if (!listsChange(changes, GIT_PUSH_BRANCHES)) {
      const branch = await copies.branchOf(task, destination);
      return { owned: branch ? [branch] : [], working };
    }
    const stay = taskStay(task);
    const answer = taskPushBranchesSchema.parse(
      await ask(
        "inf:work:git-push-branches",
        [{ task, ...(stay === undefined ? {} : { stay }), destination }],
        AbortSignal.timeout(HOME_READ_MS),
      ),
    );
    return { owned: answer.owned, working: [...new Set([...working, ...answer.working])] };
  };
}
