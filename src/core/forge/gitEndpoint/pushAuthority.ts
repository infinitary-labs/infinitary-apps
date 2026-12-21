import type { GitPushRepository, ReadTaskPushBranches } from "@shared/gitPush";
import type { KeyOwner } from "./keys";
import type { PushRights } from "./refRule";

type AuthoritySource = {
  destination: GitPushRepository;
  taskPushBranches: ReadTaskPushBranches;
  createdAt: (taskId: string) => readonly string[] | undefined;
  cleanupWorking: () => readonly string[] | Promise<readonly string[]>;
  log: (line: string) => void;
};

type Authority = { rights: PushRights; workingBranches: Set<string> };

export async function pushAuthorityOf(
  owner: KeyOwner,
  source: AuthoritySource,
): Promise<Authority> {
  if (owner.kind === "app")
    return { rights: { kind: "app", refs: owner.refs }, workingBranches: new Set() };
  if (owner.kind === "cleanup") {
    try {
      return {
        rights: { kind: "cleanup", created: new Set(source.createdAt(owner.taskId)) },
        workingBranches: new Set(await source.cleanupWorking()),
      };
    } catch {
      return { rights: { kind: "fetch" }, workingBranches: new Set() };
    }
  }
  if (owner.kind === "task") {
    try {
      const branches = await source.taskPushBranches(owner.taskId, source.destination);
      return {
        rights: {
          kind: "task",
          owned: new Set(branches.owned),
          createdHere: new Set(source.createdAt(owner.taskId)),
        },
        workingBranches: new Set(branches.working),
      };
    } catch (error) {
      // i18n-exempt: the code-host health log is read by crewmates in English.
      source.log(
        `git endpoint: could not read push authority for task ${owner.taskId}: ${String(error)}`,
      );
      return { rights: { kind: "unconfirmed-task" }, workingBranches: new Set() };
    }
  }
  return { rights: { kind: "fetch" }, workingBranches: new Set() };
}
