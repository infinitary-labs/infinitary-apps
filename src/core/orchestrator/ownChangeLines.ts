import type { RepoView } from "@shared/repos";
import { COMMITS_UNDER_READ, type WorkOrderResponse } from "@shared/work";
import type { OwnEarlierAt } from "@shared/workCopies";
import type { CrewMachines } from "../placed/crewMachines";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { ApprovedVersion } from "../workspace/stackedBase";
import type { ChangeLineCount, WorkspaceService } from "../workspace/workspaceService";
import { offeredWork } from "./ownWork";

type Reading = WorkOrderResponse<"inf:working-copy:revision">;

type CountOwners = {
  /** The projects, whose folder and batch record the own work recorded at an offer is read by. */
  repos?: { get(repoId: string): RepoView | undefined };
  workspace: Pick<WorkspaceService, "commitsUnder" | "changeLines"> &
    Partial<Pick<WorkspaceService, "ownWorkLines">>;
};

type LineOwners = CountOwners & {
  tasks: TaskService;
  machines?: Pick<CrewMachines, "revision" | "findsReplays">;
};

/**
 * The count of a version that was offered for merging, read from the own work recorded for it
 * then (docs/forge.md, "A change's own work"). Undefined for any other version, and where the
 * project's folder no longer holds that work.
 */
export async function offeredLines(
  { repos, workspace }: CountOwners,
  record: TaskRecord,
  head: string | undefined,
): Promise<ChangeLineCount | undefined> {
  const work = repos && offeredWork({ repos }, record, head);
  const dir = record.repoId && repos?.get(record.repoId)?.path;
  return (work && dir && (await workspace.ownWorkLines?.(dir, work))) || undefined;
}

/**
 * The first reading of a version on another computer that holds its working copy, which names the
 * batch versions the change may be built on. Undefined for a change on this one, or where that
 * computer does not answer.
 */
export async function linesThere(
  { tasks, machines }: Pick<LineOwners, "tasks" | "machines">,
  record: TaskRecord,
  at: {
    offered: string | undefined;
    batchBases: readonly string[];
    ownEarlier: readonly OwnEarlierAt[];
  },
): Promise<{ machine: string; reading: Reading } | undefined> {
  const { offered, batchBases, ownEarlier } = at;
  const machine = record.deviceId;
  if (!machine) return undefined;
  const startedOn = tasks.graph.startedOn(record)?.head;
  // An older computer reads only the names it knows, so each is sent where there is one to name.
  const reading = ownEarlier.length
    ? await machines?.revision(
        machine,
        record.id,
        offered,
        startedOn,
        batchBases,
        undefined,
        undefined,
        undefined,
        ownEarlier,
      )
    : batchBases.length
      ? await machines?.revision(machine, record.id, offered, startedOn, batchBases)
      : await machines?.revision(machine, record.id, offered, startedOn);
  return reading && { machine, reading };
}

/**
 * The lines a task's change adds and deletes at `head`, as the merge
 * card's Lines cell shows them (docs/card-authoring.md, "The host's settle
 * facts"): once that version was offered, those of its recorded own work (`offeredLines`),
 * and before that worked out the same way. The work under the change is left out: every version there that a
 * merge approval of another task covers, since that work merges on its own,
 * the version the change's record says it started on, whether or not its
 * approval still stands, and the batch the change was rebuilt on, less
 * the change's own earlier versions that batch carried (`changeCountFrom`).
 * What is left is counted from the default branch as the change took it
 * (`stackedBase`), so taking in newer commits from it, or a rebase that
 * replays the work under the change, moves no line into the count.
 * A review lines an earlier passed version up from the same commit
 * (`Reviews.ownStart`).
 *
 * Only the home knows which versions are approved, so for a change on
 * another computer (`there`, with its reading at `head`) it names them, with
 * the commits their merges made, and that computer, which holds the change,
 * counts again. A count it could not take again is undefined, never the
 * first one, which would show the work under the change as its own. An older
 * computer names no commits and its first count stands.
 */
export async function ownChangeLines(
  options: LineOwners,
  record: TaskRecord,
  read: {
    head: string;
    batchBases: readonly string[];
    /** Those of `batchBases` that carried the change's own earlier versions (`changeCountFrom`). */
    ownEarlier?: readonly OwnEarlierAt[];
    /** The branch counted from in place of the project's own (`WorkspaceService.taskReviewBase`). */
    defaultBranch?: string;
    there?: { machine: string; reading: Reading };
  },
): Promise<ChangeLineCount | Reading["changeLines"] | null> {
  const { tasks, workspace, machines } = options;
  const { head, batchBases, ownEarlier = [], defaultBranch, there } = read;
  const recorded = await offeredLines(options, record, head);
  if (recorded) return recorded;
  const startedOn = tasks.graph.startedOn(record)?.head;
  const commits = there
    ? (there.reading.commitsUnder ?? [])
    : await workspace.commitsUnder(record.repoDir, head, defaultBranch);
  // A replay is a commit under the change, so a change with none there has nothing to look for.
  const seeksReplays =
    commits.length > 0 && (!there || Boolean(machines?.findsReplays?.(there.machine)));
  const versions = new Map<string, ApprovedVersion>();
  const candidates: ApprovedVersion[] = [
    // An older computer is asked again only about a version it listed itself.
    ...(startedOn && (!there || seeksReplays || commits.includes(startedOn))
      ? [{ head: startedOn }]
      : []),
    ...tasks.graph.approvedAmong(record, commits),
    ...(seeksReplays ? tasks.graph.approvedBeside(record, COMMITS_UNDER_READ) : []),
  ];
  for (const version of candidates)
    if (version.landed || !versions.has(version.head)) versions.set(version.head, version);
  const named = [...versions.values()]
    .slice(0, COMMITS_UNDER_READ)
    .map(({ head: at, landed }) => ({ head: at, ...(landed ? { landed } : {}) }));
  if (!there)
    return workspace.changeLines(
      record.repoDir,
      head,
      named,
      defaultBranch,
      batchBases,
      ownEarlier,
    );
  const { machine, reading } = there;
  if (named.every((version) => version.head === reading.builtOn)) return reading.changeLines;
  const again = await machines
    ?.revision(
      machine,
      record.id,
      head,
      startedOn,
      batchBases,
      undefined,
      undefined,
      named,
      ownEarlier,
    )
    .catch(() => undefined);
  return again?.changeLines;
}
