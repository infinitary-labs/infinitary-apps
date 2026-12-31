import type { BatchChange, BatchRecord } from "@shared/batches";
import type { OwnWork } from "@shared/ownWork";
import type { RepoView } from "@shared/repos";
import { COMMITS_UNDER_READ } from "@shared/work";
import { branchWorkGoesInto } from "@shared/workingBranch";
import { background } from "../background";
import { type BatchBranchVersion, mergedAt, recordedVersions } from "../batches/branchVersions";
import { headHere, LEFT_OUT_WORDS, untoldWords } from "../batches/combine";
import { changeLineBatchBases, declarationsOf, goesInBeside } from "../batches/line";
import { carriedCommit, type OwnWorkRead, ownWorkOf } from "../batches/ownWork";
import { fetchDefault } from "../batches/stackReplay";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskGraph } from "../tasks/taskGraph";
import { TaskService } from "../tasks/taskService";
import { heldIn, nearestAncestor } from "../workspace/ancestry";
import { defaultBranchName, resolveCommit, reviewDiffBase } from "../workspace/changeReading";
import { git, NO_LAZY_FETCH } from "../workspace/git";
import { approvedInto, unapprovedUnder } from "./baseFollow";
import { mergesInOwnBatch } from "./workShape";

/**
 * Each task's own work as recorded at its offers, one ref per version, so git keeps those commits
 * while the change may still go in (docs/forge.md, "A change's own work").
 */
const OWN_REF_PREFIX = "refs/infinitary/own/";
/** Where an offer reads the branch work goes into, apart from what a batch or a task fetches. */
const MAIN_REF = "refs/infinitary/own-main";

/** The newest offers a task keeps its own work of, beside the version its approval covers. */
const OFFERS_KEPT = 6;

type Projects = { get(repoId: string): RepoView | undefined };
type Owners = { tasks: TaskService; repos: Projects };

const projectOf = ({ repos }: Pick<Owners, "repos">, record: Pick<TaskRecord, "repoId">) =>
  record.repoId ? repos.get(record.repoId) : undefined;

/**
 * The own work recorded for a task's change at `head`. Undefined for a version offered before the
 * app recorded it, and once an earlier version of the change it counts in has merged, whose files
 * are then on the branch work goes into.
 */
export function offeredWork(
  owners: Pick<Owners, "repos">,
  record: Pick<TaskRecord, "id" | "repoId" | "delivery"> | undefined,
  head: string | undefined,
): OwnWork | undefined {
  const work = record?.delivery?.ownWork?.find((entry) => entry.head === head);
  if (!record || !work) return undefined;
  const batch = projectOf(owners, record)?.batch;
  const merged = ({ head: at }: { head: string }) =>
    batch !== undefined && mergedAt(batch, { taskId: record.id, head: at });
  return work.earlier?.some(merged) ? undefined : work;
}

/** The commit an offered version's own difference is read from, for `LineageQuestion.ownBase`. */
export function ownBaseAt(
  owners: Pick<Owners, "repos">,
  record: Pick<TaskRecord, "id" | "repoId" | "delivery">,
  head: string,
): { ownBase?: string } {
  const work = offeredWork(owners, record, head);
  return work ? { ownBase: `${work.commit}^` } : {};
}

/** The commit `name` is in `dir`; undefined without one there. */
export async function commitAt(dir: string, name: string | undefined): Promise<string | undefined> {
  if (!name || !dir) return undefined;
  return (await resolveCommit(dir, name)) ?? undefined;
}

/**
 * Every version the task under a change pushed: the change may have been built on any of them.
 * That task is the one the change's record names or, where it names none, `after`, the one its
 * branch was found to sit on (`unnamedBase`, `./baseFollow`).
 */
export function parentVersions(
  tasks: TaskService,
  change: Pick<BatchChange, "taskId" | "after">,
): string[] {
  const builtOn = tasks.graph.startedOn(tasks.get(change.taskId));
  const under = builtOn?.task.id ?? change.after;
  const pushed = (under && tasks.changeFor(under)?.versions) || [];
  return [
    ...new Set([...(builtOn ? [builtOn.head] : []), ...pushed.map((version) => version.head)]),
  ];
}

const lineEntry = (batch: BatchRecord, taskId: string, head: string) =>
  [...batch.line, ...(batch.open?.members ?? [])].find(
    (each) => each.taskId === taskId && each.head === head,
  );

/** Whether that version is a declared fix of a held batch, or went in line as one. */
const isFix = (batch: BatchRecord, taskId: string, head: string) =>
  declarationsOf(batch, { taskId, head }).length > 0 ||
  lineEntry(batch, taskId, head)?.heldBase !== undefined;

/**
 * The batch version a version of a task's change is known to be built on: a saved mark, or the
 * held version a declared fix is measured from. Undefined where the branch itself says it.
 */
async function knownBase(
  dir: string,
  batch: BatchRecord,
  taskId: string,
  head: string,
): Promise<BatchBranchVersion | undefined> {
  const entry = lineEntry(batch, taskId, head);
  if (!isFix(batch, taskId, head) && !entry?.onBatch) return undefined;
  const at = await nearestAncestor(dir, head, changeLineBatchBases(batch, taskId, head));
  if (!at) return undefined;
  return (
    recordedVersions(batch).find((version) => version.head === at) ?? {
      head: at,
      members: entry?.onBatch?.head === at ? entry.onBatch.members : [],
    }
  );
}

/** The branch a task's work goes into, read from where the project lives, else as last fetched. */
async function mainOf(
  dir: string,
  record: TaskRecord,
  repo: RepoView,
): Promise<{ main: string; name?: string }> {
  let name = branchWorkGoesInto(record, repo);
  try {
    name ??= await defaultBranchName(dir);
    const remote = repo.origin ? { remote: repo.origin } : {};
    const main = await fetchDefault({
      ...{ repoDir: dir, defaultBranch: name, ref: MAIN_REF },
      ...remote,
    });
    return { main, name };
  } catch {
    return {
      main: await reviewDiffBase(dir, undefined, branchWorkGoesInto(record, repo)),
      ...(name ? { name } : {}),
    };
  }
}

/** A task's own work at `head`, worked out now in its project's folder; undefined without `head` there. */
async function readWork(
  { tasks, repos }: Owners,
  record: TaskRecord,
  repo: RepoView,
  head: string,
): Promise<{ read: OwnWorkRead; main: string; stacked: boolean } | undefined> {
  const dir = repo.path;
  const remote = repo.origin ? { remote: repo.origin } : {};
  if (!(await headHere({ repoDir: dir, branch: record.branch ?? "", head, ...remote })))
    return undefined;
  const { main, name } = await mainOf(dir, record, repo);
  const { batch } = repo;
  const on = batch && (await knownBase(dir, batch, record.id, head));
  const startedOn = tasks.graph.startedOn(record);
  const holds = startedOn && (await heldIn(dir, [startedOn.head], head)).size > 0;
  const commits = await git(
    dir,
    ["rev-list", "--topo-order", `--max-count=${COMMITS_UNDER_READ}`, `${head}^@`, `^${main}`],
    { env: NO_LAZY_FETCH },
  );
  const under = commits.split("\n").filter(Boolean);
  const merged = (id: string) => {
    const task = tasks.get(id);
    return task && TaskGraph.mergedAt(task);
  };
  const read = await ownWorkOf({
    repoDir: dir,
    taskId: record.id,
    head,
    main,
    versions: batch ? recordedVersions(batch) : [],
    ...(on ? { on } : {}),
    ...(startedOn && holds ? { parent: { taskId: startedOn.task.id, head: startedOn.head } } : {}),
    ...(startedOn ? { parentVersions: parentVersions(tasks, { taskId: record.id }) } : {}),
    // A replay is a commit under the change, so one with none there has nothing to look for. A fix
    // of a held batch goes in whole: one that waited on another approval would hold up the line.
    approved:
      under.length && !(batch && isFix(batch, record.id, head))
        ? await approvedInto(tasks, record, dir, head, repos, [
            ...tasks.graph.approvedAmong(record, under),
            ...tasks.graph.approvedBeside(record, COMMITS_UNDER_READ),
          ])
        : [],
    stands: (carried) => !batch || goesInBeside(batch, record.id, carried, merged),
    ...(batch?.regenerated !== undefined ? { regenerates: true } : {}),
  });
  const base = record.delivery?.prBase;
  return { read, main, stacked: base !== undefined && name !== undefined && base !== name };
}

/**
 * Works out the own work of a task's change as `head` is offered for merging and keeps it for
 * every later step. Answers why the version may not be offered, in words its crewmate reads:
 * it holds work its base does not account for, or brings back work the change under it dropped.
 * Only a change its project's batch carries is refused, since a pull request of its own merges
 * whole; a declared fix of a held batch and a reviewed pull request are the combine's to judge.
 * What cannot be read now is refused nothing and recorded nowhere: the line works it out again.
 */
export async function offerWork(
  owners: Owners,
  taskId: string,
  head: string,
): Promise<string | undefined> {
  const { tasks } = owners;
  const record = tasks.get(taskId);
  const repo = record && projectOf(owners, record);
  if (!record || !repo?.path || record.delivery?.checkTarget) return undefined;
  const batched =
    mergesInOwnBatch(record, repo) &&
    !(repo.batch && declarationsOf(repo.batch, { taskId, head }).length > 0);
  const unread = (caught: unknown) => {
    console.warn("[own-work] working out a change's own work:", caught);
    return undefined;
  };
  const found = await readWork(owners, record, repo, head).catch(unread);
  if (!found) return undefined;
  const { work, untold } = found.read;
  if (untold) {
    if (!batched) return undefined;
    const builtOn = tasks.graph.startedOn(record)?.head;
    return untoldWords(untold, builtOn, undefined);
  }
  // A pull request onto another branch names that branch's work as its base, and waits for it.
  if (batched && !found.stacked) {
    const past = [found.main, work.base];
    const asked = await unapprovedUnder(tasks, record, repo, head, past)
      .then((other) => ({ other }))
      .catch(unread);
    if (!asked) return undefined;
    if (asked.other) return LEFT_OUT_WORDS.unapprovedWork(asked.other.head, asked.other.name);
  }
  await keepWork(tasks, taskId, repo.path, work);
  return undefined;
}

const refOf = (taskId: string, head: string, part = "") =>
  `${OWN_REF_PREFIX}${taskId}/${head}${part}`;

/** Keeps `work` on its task's record and its commits on refs of that task. */
export async function keepWork(
  tasks: TaskService,
  id: string,
  dir: string,
  work: OwnWork,
): Promise<void> {
  // The refs first: a record git may clean up under is no record.
  await git(dir, ["update-ref", refOf(id, work.head, "/work"), work.commit]);
  if (carriedCommit(work) !== work.commit)
    await git(dir, ["update-ref", refOf(id, work.head, "/carried"), carriedCommit(work)]);
  const delivery = tasks.get(id)?.delivery;
  const approved = delivery?.mergeAuthorization;
  const covered = new Set(
    [approved, ...(approved?.queued ?? [])].flatMap((entry) =>
      entry ? [entry.approvedHead, TaskGraph.newestApproved(entry)] : [],
    ),
  );
  const entries = [...(delivery?.ownWork ?? []).filter((each) => each.head !== work.head), work];
  const kept = entries.filter(
    (each, place) => place >= entries.length - OFFERS_KEPT || covered.has(each.head),
  );
  tasks.delivery.recordChangeEvidence(id, { ownWork: kept });
  await dropRefs(dir, id, new Set(kept.map((each) => each.head)));
}

async function dropRefs(dir: string, taskId: string, kept: ReadonlySet<string>): Promise<void> {
  const prefix = `${OWN_REF_PREFIX}${taskId}/`;
  const refs = await git(dir, ["for-each-ref", "--format=%(refname)", prefix]);
  for (const ref of refs.split("\n").filter(Boolean))
    if (!kept.has(ref.slice(prefix.length).split("/")[0] as string))
      await git(dir, ["update-ref", "-d", ref]);
}

/** Lets git clean up a change's recorded own work once its task closed, landed or not. */
export function dropClosedWork({ tasks, repos }: Owners): () => void {
  return tasks.onChange(({ taskIds }) => {
    for (const taskId of taskIds) {
      const record = tasks.get(taskId);
      if (!record?.delivery?.ownWork?.length || !TaskService.isClosed(record)) continue;
      const dir = projectOf({ repos }, record)?.path;
      if (dir)
        background.start(
          "drop-own-work-refs",
          dropRefs(dir, taskId, new Set()).catch((caught: unknown) => {
            console.warn("[own-work] dropping a closed change's refs:", caught);
          }),
        );
    }
  });
}
