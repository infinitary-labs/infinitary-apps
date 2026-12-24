import { COMMITS_UNDER_READ, type WorkOrderResponse } from "@shared/work";
import type { CrewMachines } from "../placed/crewMachines";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { RepoRegistry } from "../workspace/repoRegistry";
import type { ChangeLineCount, WorkspaceService } from "../workspace/workspaceService";

type Reading = WorkOrderResponse<"inf:working-copy:revision">;

/**
 * The lines a task's change adds and deletes at `head`, as the merge
 * card's Lines cell shows them (docs/card-authoring.md, "The host's settle
 * facts"). The work under the change is left out: every version there that a
 * merge approval of another task covers, since that work merges on its own,
 * the version the change's record says it started on, whether or not its
 * approval still stands, and the batch the change was rebuilt on. What is
 * left is counted from the default branch as the change took it
 * (`stackedBase`), so taking in newer commits from it, or a rebase that
 * replays the work under the change, moves no line into the count.
 *
 * Only the home knows which versions are approved, so for a change on
 * another computer (`there`, with its reading at `head`) it names them and
 * that computer counts again. A count it could not take again is
 * undefined, never the first one, which would show the work under the
 * change as its own. An older computer names no commits and its first count
 * stands.
 */
export async function ownChangeLines(
  options: {
    tasks: TaskService;
    repos: Pick<RepoRegistry, "get">;
    workspace: Pick<WorkspaceService, "commitsUnder" | "changeLines" | "heldIn">;
    machines?: Pick<CrewMachines, "revision" | "findsReplays">;
  },
  record: TaskRecord,
  read: {
    head: string;
    batchBases: readonly string[];
    /** The branch counted from in place of the project's own (`WorkspaceService.taskReviewBase`). */
    defaultBranch?: string;
    there?: { machine: string; reading: Reading };
  },
): Promise<ChangeLineCount | Reading["changeLines"] | null> {
  const { tasks, repos, workspace, machines } = options;
  const { head, batchBases, defaultBranch, there } = read;
  const startedOn = tasks.graph.startedOn(record)?.head;
  const commits = there
    ? (there.reading.commitsUnder ?? [])
    : await workspace.commitsUnder(record.repoDir, head, defaultBranch);
  // A replay is a commit under the change, so a change with none there has nothing to look for.
  const seeksReplays =
    commits.length > 0 && (!there || Boolean(machines?.findsReplays?.(there.machine)));
  const approved = [
    ...tasks.graph.approvedAmong(record, commits),
    ...(seeksReplays ? tasks.graph.approvedBeside(record, COMMITS_UNDER_READ) : []),
  ];
  // Work whose merge the change took in is on the default branch as the change has it, where later
  // commits may have moved or removed it: left out as a version too, it would count as the change's.
  const landings = new Map(
    approved.flatMap((each) => (each.landed ? [[each.head, each.landed]] : [])),
  );
  const took = landings.size
    ? await workspace.heldIn(
        there ? (repos.get(record.repoId ?? "")?.path ?? record.repoDir) : record.repoDir,
        [...new Set(landings.values())],
        there ? (there.reading.changeLines?.base ?? head) : head,
      )
    : new Set<string>();
  const versions = [
    ...new Set([
      // An older computer is asked again only about a version it listed itself.
      ...(startedOn && (!there || seeksReplays || commits.includes(startedOn)) ? [startedOn] : []),
      ...approved.map((each) => each.head),
    ]),
  ]
    .filter((version) => !took.has(landings.get(version) ?? ""))
    .slice(0, COMMITS_UNDER_READ);
  if (!there)
    return workspace.changeLines(record.repoDir, head, versions, defaultBranch, batchBases);
  const { machine, reading } = there;
  if (versions.every((version) => version === reading.builtOn)) return reading.changeLines;
  const again = await machines
    ?.revision(machine, record.id, head, startedOn, batchBases, undefined, undefined, versions)
    .catch(() => undefined);
  return again?.changeLines;
}
