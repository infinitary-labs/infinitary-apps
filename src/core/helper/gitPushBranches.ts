import {
  type ReadTaskPushBranches,
  type TaskPushBranches,
  taskPushBranchesSchema,
} from "@shared/gitPush";
import type { WorkInvokeChannel } from "@shared/ipc";
import { contractChange, listsChange } from "../connection/contractChanges";
import { WorkRequestAbortedError } from "../devices/homeLink";
import type { GitRouteHandle } from "../forge/gitEndpoint/openGitRoute";
import type { PlacedTasks } from "./placedTasks";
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
    const working = await copies.workingBranchesOf(destination.host, destination.repository);
    const local = async (): Promise<TaskPushBranches> => {
      const branch = await copies.branchOf(task, destination);
      return { owned: branch ? [branch] : [], working };
    };
    if (!listsChange(homeChanges(), GIT_PUSH_BRANCHES)) return local();
    const stay = taskStay(task);
    try {
      const answer = taskPushBranchesSchema.parse(
        await ask(
          "inf:work:git-push-branches",
          [{ task, ...(stay === undefined ? {} : { stay }), destination }],
          AbortSignal.timeout(HOME_READ_MS),
        ),
      );
      return { owned: answer.owned, working: [...new Set([...working, ...answer.working])] };
    } catch (error) {
      if (!(error instanceof WorkRequestAbortedError)) throw error;
      return local();
    }
  };
}

type HelperGitRouteOptions = {
  copies: WorkingCopies;
  ask: HelperGitPushOptions["ask"];
  homeChanges?: () => readonly string[] | null;
  tasks: Pick<PlacedTasks, "state">;
};

export function attachHelperGitRoute(
  route: GitRouteHandle | undefined,
  options: HelperGitRouteOptions,
): void {
  const { copies, ask, homeChanges, tasks } = options;
  route?.attach({
    taskPushBranches: helperGitPushBranches({
      copies,
      ask,
      homeChanges: () => homeChanges?.(),
      taskStay: (task) => tasks.state(task).stay,
    }),
    workingBranches: (host, repository) => copies.workingBranchesOf(host, repository),
    accountFor: (owner, host, repository) => copies.accountFor(owner, host, repository),
  });
}
