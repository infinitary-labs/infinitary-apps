import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Said, type SaidPart, said, saidLine, saidPart } from "@shared/i18n/said";
import {
  keepsAtClose,
  LEFTOVERS_DATA_KEY,
  LET_GO_DATA_KEY,
  type LeftoversReport,
  type LetGoReport,
  leftoversKept,
  leftoversLine,
  leftoversLineSaid,
  type ProgramOutcome,
  reportsAnything,
  type StopOutcome,
  type TaskStop,
} from "@shared/leftoverPrograms";
import { gitCleanupKey, hostEnv, takeGitCreated } from "../hostEnv";
import { windowsBash } from "../pi/windowsBash";
import { type DiskPauses, diskPausesAt } from "../placed/diskPauses";
import {
  endHolder,
  endShellLeftovers,
  findFolderHolders,
  type HolderOptions,
} from "../placed/folderHolders";
import { processRoots } from "../placed/processRoots";
import type { ShellGroup, ShellGroups } from "../placed/shellGroups";
import { hostPlatform } from "../platform";
import { removeUnlocking } from "../removePastRefusals";
import type { TaskRecord } from "../storage/taskRecords";
import { type KeptJob, type KeptJobs, keptJobsAt } from "./keptJobs";
import { keepLeftovers, LeftBehindHere, type LeftBehindOptions } from "./leftBehind";
import { dropStopsLeftWith, readStopsLeftWith } from "./stopsLeftWith";
import { handOverStops, stampGitBranches, takeKeeps, takeStops } from "./taskStops";
import { TEMP_DIR_NAME } from "./taskTemp";
import { endWindowsTree } from "./windowsTree";

/**
 * A closed task's leftovers (docs/leftover-programs.md): what its crewmate started
 * that outlives the commands that started it. The close runs each stop the
 * crewmate registered, newest first; ends every program still in a process
 * group one of its shell commands led; then ends the programs that still
 * hold the task's working copy or temporary folder and belong to no live
 * task, before either folder goes, leaving a virtual machine or container
 * runtime other work may share. A task carried on by a successor hands that
 * task its stops, with the group of each command that registered one, and
 * runs none of them, but for those that run in the container this close
 * destroys. The same sweep runs on a computer that runs work, inside its
 * close order, and answers its report home.
 */

/** How long one registered stop may run before it is ended and counted as not finished. */
export const STOP_TIME_MS = 60_000;

/** How long a stop's git key outlives the stop's own time, for a push still being answered at the kill. */
const KEY_MARGIN_MS = 10_000;

/** A task's container as its close finds it: `enter` runs a command inside, while it is there to run one. */
export type ClosingEnvironment = { name: string; enter?: string; close: () => Promise<void> };

export type LeftoverSweep = {
  /**
   * The task whose close this is: its stops may delete the branches it
   * created through this computer's git endpoint. Absent, they get no key
   * that pushes.
   */
  taskId?: string;
  /** The task's own folder, which keeps its stops. */
  taskFolder: string;
  /** The folders whose holders are its leftovers: its working copy and temporary folder. */
  folders: readonly string[];
  /**
   * The container its commands ran in, when it had one. The stops registered
   * inside run there and then it goes, with every program in it. The folders'
   * holders are not looked for: a runtime's own virtual machine holds them
   * for every task's container, and ending it would end the others.
   */
  environment?: ClosingEnvironment;
  /**
   * The task that carries its work on, on this same computer: its folder and
   * key, and where a shell group whose command registered a stop it takes
   * goes on, its mark renamed as the stop is there (`shells`).
   */
  handTo?: { folder: string; key: string; shells?: (group: number, shell: ShellGroup) => void };
  /**
   * What the close does with the task's keeps (docs/leftover-programs.md, "A
   * job the captain asked to keep"): keep them running, or run their removes
   * after the stops. Absent, they are removed. With `handTo`, "keep" leaves
   * them running here instead of handing them on, for a task that may run
   * on another computer; anything else hands them on with the stops.
   */
  keeps?: "keep" | "remove";
  holders?: HolderOptions;
  /**
   * The process groups its shell commands ran in (`ShellGroups.take`): what is
   * still running in them ends, wherever it works now, unless it goes on with
   * a stop the task that carries the work on takes (`handTo`).
   */
  shells?: ReadonlyMap<number, ShellGroup>;
  stopTimeMs?: number;
  graceMs?: number;
  endDiskPauses?: () => Promise<ProgramOutcome[]>;
};

/**
 * Runs one stop in its own process group, in the folder it was registered in
 * when that is still there. On Windows it runs in Git Bash, where the crew's
 * commands run and the stop was written (`windowsBash`), and one that runs
 * past its time ends with every program under it (`taskkill /T`).
 */
export function runStop(
  stop: TaskStop,
  fallbackCwd: string,
  timeMs: number,
  enter?: string,
): Promise<StopOutcome> {
  const cwd = stop.cwd && existsSync(stop.cwd) ? stop.cwd : fallbackCwd;
  // The task's own key opens nothing once it closed, and the key every other
  // child carries only fetches: a stop gets a key that deletes only the
  // branches its task created, closed when the stop ends.
  const key =
    stop.git && !enter
      ? gitCleanupKey(stop.git.task, stop.git.branches, timeMs + KEY_MARGIN_MS)
      : undefined;
  const windows = hostPlatform() === "win32";
  const ownGroup = !windows;
  const bash = windows ? windowsBash() : undefined;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: StopOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // A push the endpoint refused fails the stop even when its command
      // went on to exit cleanly, as one ending in `|| true` does.
      const refused = key?.done() ?? [];
      resolve(
        outcome.outcome === "ran" && refused.length > 0
          ? { label: stop.label, outcome: "failed" }
          : outcome,
      );
    };
    let child: ReturnType<typeof spawn>;
    try {
      const shell = enter ?? bash;
      child = spawn(shell ?? stop.command, shell ? ["-c", stop.command] : [], {
        shell: !shell,
        cwd: existsSync(cwd) ? cwd : undefined,
        env: hostEnv(key?.env),
        stdio: "ignore",
        detached: ownGroup,
        windowsHide: true,
      });
    } catch {
      key?.done();
      resolve({ label: stop.label, outcome: "failed" });
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (ownGroup && child.pid) process.kill(-child.pid, "SIGKILL");
        else if (windows && child.pid) endWindowsTree(child.pid, () => child.kill("SIGKILL"));
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      finish({ label: stop.label, outcome: "timed-out" });
    }, timeMs);
    child.once("error", () => finish({ label: stop.label, outcome: "failed" }));
    child.once("exit", (code) =>
      finish(
        code === 0
          ? { label: stop.label, outcome: "ran" }
          : { label: stop.label, outcome: "failed", ...(code !== null ? { exitCode: code } : {}) },
      ),
    );
  });
}

/**
 * Runs one kept job's command in its kept folder. A close's remove and Kept
 * running's Check and Remove all run through it, so a command written with
 * a relative path does the same at each. A folder that is gone is made
 * again, readable only by the user, so the command never runs in the folder
 * that holds every other job's; one that cannot be made runs nothing and
 * counts as failed, so a close goes on to its other leftovers.
 */
export function runKeptCommand(
  label: string,
  command: string,
  folder: string,
  timeMs: number,
): Promise<StopOutcome> {
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch {
    return Promise.resolve({ label, outcome: "failed" });
  }
  const stop: TaskStop = { id: "s1", label, command, cwd: folder, at: 0 };
  return runStop(stop, dirname(folder), timeMs);
}

export function leftBehindHere(
  options: Omit<LeftBehindOptions, "runStop"> & { stopTimeMs?: number },
): LeftBehindHere {
  const { stopTimeMs, ...rest } = options;
  return new LeftBehindHere({
    ...rest,
    runStop: (stop, cwd) => runStop(stop, cwd, stopTimeMs ?? STOP_TIME_MS),
  });
}

export async function sweepLeftovers(input: LeftoverSweep): Promise<LeftoversReport> {
  const paused = (await input.endDiskPauses?.()) ?? [];
  const { environment } = input;
  const timeMs = input.stopTimeMs ?? STOP_TIME_MS;
  const inside = await runInside(input.taskFolder, environment, timeMs);
  // One that could not be destroyed stays in its own record, for the next start to destroy.
  if (environment)
    await environment
      .close()
      .catch(() => inside.push({ label: environment.name, outcome: "failed" }));
  // Its record closed before this sweep, so its key already opens nothing;
  // its stops carry the branches it created on, wherever they run next.
  if (input.taskId) stampGitBranches(input.taskFolder, input.taskId, takeGitCreated(input.taskId));
  // A merged or answered close, or one that leaves the job to a close still to
  // come, keeps the job running, its folder kept: taken before the hand-over,
  // which would take it along.
  const kept: NonNullable<LeftoversReport["kept"]> =
    input.keeps === "keep"
      ? takeKeeps(input.taskFolder)
          .map(({ cwd: _cwd, at: _at, ...job }) => job)
          .reverse()
      : [];
  // A task carried on hands its stops, and any keeps left, to the task that goes on, and runs none.
  const handed = input.handTo
    ? handOverStops(input.taskFolder, input.handTo.folder)
    : { stops: 0, keeps: 0, ids: new Map<string, string>() };
  // What a handed stop stops is the successor's to keep, so its group goes
  // on with it: the successor's let-go keeps it while the stop is registered,
  // and its close runs the stop and then ends what is left in it.
  const shells = new Map(input.shells);
  for (const [group, shell] of shells) {
    const stops = shell.stops?.flatMap((id) => handed.ids.get(id) ?? []) ?? [];
    if (stops.length === 0 || !input.handTo?.shells) continue;
    input.handTo.shells(group, { ...shell, stops });
    shells.delete(group);
  }
  const handedTo =
    input.handTo && handed.stops + handed.keeps > 0
      ? {
          ...(handed.stops > 0 ? { handed: handed.stops } : {}),
          ...(handed.keeps > 0 ? { handedKeeps: handed.keeps } : {}),
          handedTo: input.handTo.key,
        }
      : {};
  const ran: { stop: TaskStop; outcome: StopOutcome }[] = [];
  const removes: { stop: TaskStop; outcome: StopOutcome }[] = [];
  if (!input.handTo) {
    for (const stop of takeStops(input.taskFolder, { inside: false }))
      ran.push({ stop, outcome: await runStop(stop, input.taskFolder, timeMs) });
    // Any other close removes a job, once, after the stops, in its kept folder as
    // Kept running's Remove does, never in the shell's folder the keep was
    // recorded in, usually the working copy. A remove kept unfinished keeps
    // that folder, so a cleanup look's rerun runs it there too.
    for (const keep of takeKeeps(input.taskFolder)) {
      const stop: TaskStop = {
        id: keep.id,
        label: keep.label,
        command: keep.remove,
        cwd: keep.folder,
        at: keep.at,
      };
      const outcome = await runKeptCommand(keep.label, keep.remove, keep.folder, timeMs);
      // A job removed cleanly takes its kept folder; a failed remove keeps both for a later look.
      // A folder the job left read-only is made writable once; one still not gone stays, never stopping the close.
      if (outcome.outcome === "ran") await removeUnlocking(keep.folder);
      removes.push({ stop, outcome });
    }
  }
  const stops = [...inside, ...ran.map((entry) => entry.outcome)];
  const keepsReport = {
    ...(kept.length > 0 ? { kept } : {}),
    ...(removes.length > 0 ? { removed: removes.map((entry) => entry.outcome) } : {}),
  };
  const unfinished = [...ran, ...removes];
  const graced = input.graceMs !== undefined ? { graceMs: input.graceMs } : {};
  const leftInGroups = input.shells
    ? await endShellLeftovers((group) => shells.get(group), input.folders, {
        ...graced,
        ...shellGuardsOf(input.holders),
      })
    : [];
  const pausedBirths = new Map(paused.map(({ pid, started }) => [pid, started]));
  const ended = [
    ...paused,
    ...leftInGroups.filter(({ pid, started }) => pausedBirths.get(pid) !== started),
  ];
  // Its folders go either way, so what still holds them ends (the captain's
  // answer on the review of INF-3447's piece 1).
  const reading = await findFolderHolders(
    environment ? [] : input.folders.filter((folder) => existsSync(folder)),
    input.holders,
  );
  if (reading.status !== "checked") {
    const keptInFile = keepLeftovers(input.taskFolder, unfinished, ended);
    return {
      stops,
      programs: ended,
      holders: reading.status,
      ...handedTo,
      ...keepsReport,
      ...(keptInFile ? { keptInFile } : {}),
    };
  }
  const checked = new Map(ended.map(({ pid, started }) => [pid, started]));
  const programs = [
    ...ended,
    ...(await Promise.all(
      reading.holders
        // Ending a machine other work shares would stop that work's containers.
        .filter(({ pid, started, shared }) => !shared && checked.get(pid) !== started)
        .map((holder) => endHolder(holder, graced)),
    )),
  ];
  // What it could not finish stays here, for a later look (docs/leftover-programs.md).
  const keptInFile = keepLeftovers(input.taskFolder, unfinished, programs);
  return {
    stops,
    programs,
    holders: "checked",
    ...handedTo,
    ...keepsReport,
    ...(keptInFile ? { keptInFile } : {}),
  };
}

function shellGuardsOf(
  holders: HolderOptions | undefined,
): Pick<HolderOptions, "appPid" | "ownedElsewhere"> {
  return {
    ...(holders?.appPid !== undefined ? { appPid: holders.appPid } : {}),
    ...(holders?.ownedElsewhere ? { ownedElsewhere: holders.ownedElsewhere } : {}),
  };
}

export type LetGoSweep = {
  /** The process groups its shell commands ran in that it ends (`letGoShellsOf`). */
  shells: (group: number) => ShellGroup | undefined;
  /** Its working copy and temporary folder, whose holders it names and leaves running. */
  folders: readonly string[];
  /**
   * Its commands run in a container: as at the close, the folders' holders
   * are not looked for, since the runtime's virtual machine holds them for
   * every task's container.
   */
  inContainer?: boolean;
  holders?: HolderOptions;
  graceMs?: number;
};

/**
 * What a waiting crewmate's let-go does about what its commands left running
 * (docs/leftover-programs.md, "When a waiting crewmate's client lets go"): it
 * ends every program still in the process groups `shells` names, then names
 * each other program still holding the task's folders without ending it,
 * since its task is still open and a person's terminal or editor may be one
 * of them. A virtual machine or container runtime other work may share is
 * neither ended nor named.
 */
export async function sweepLetGo(input: LetGoSweep): Promise<LetGoReport> {
  const programs = await endShellLeftovers(input.shells, input.folders, {
    ...(input.graceMs !== undefined ? { graceMs: input.graceMs } : {}),
    ...shellGuardsOf(input.holders),
  });
  const present = await Promise.all(
    input.folders.map((folder) =>
      access(folder).then(
        () => folder,
        () => undefined,
      ),
    ),
  );
  const reading = await findFolderHolders(
    input.inContainer ? [] : present.filter((folder) => folder !== undefined),
    input.holders,
  );
  if (reading.status !== "checked") return { programs, stillRunning: [], holders: reading.status };
  const reported = new Map(programs.map(({ pid, started }) => [pid, started]));
  return {
    programs,
    // A machine other work may share holds every folder its containers mount,
    // so naming it would say nothing of this task's programs.
    stillRunning: reading.holders.filter(
      ({ pid, started, shared }) => !shared && reported.get(pid) !== started,
    ),
    holders: "checked",
  };
}

/**
 * The groups `groups` keeps for `owner` while its task is open, as its
 * let-go sweeps them: a group holding a stop its command registered and the
 * crewmate has not dropped is left for the close, which runs the stop and
 * then ends what is still in it.
 */
export function letGoShellsOf(
  groups: Pick<ShellGroups, "of">,
  owner: string,
): (group: number) => ShellGroup | undefined {
  return (group) => {
    const shell = groups.of(group);
    return shell?.owner === owner && !shell.stops?.length ? shell : undefined;
  };
}

/**
 * The let-go's sweep on a computer that runs work (`inf:session:detach`): the
 * same guards as its close's, and the report goes home in the order's answer.
 */
export function placedLetGo(
  tasks: PlacedTasksPart,
  groups: Pick<ShellGroups, "of">,
  { environments, ...timing }: { graceMs?: number; environments?: ClosingEnvironments } = {},
): (task: string) => Promise<LetGoReport> {
  return async (task) => {
    const folders = tasks.folders(task);
    return sweepLetGo({
      shells: letGoShellsOf(groups, task),
      folders: [folders.work, folders.temp],
      ...((await environments?.closing(task)) ? { inContainer: true } : {}),
      holders: {
        ownedElsewhere: ownedByOtherTask(
          task,
          (owner) => tasks.has(owner) && !tasks.state(owner).closed,
        ),
      },
      ...timing,
    });
  };
}

/**
 * Runs the stops registered inside a container, in it, even when another task
 * carries the work on, since what they stop goes with it. One that has no
 * container left to run in counts as failed and runs nowhere: a command
 * written for the inside never runs on the computer. None is kept for a later
 * look, which would run it there.
 */
async function runInside(
  taskFolder: string,
  environment: ClosingEnvironment | undefined,
  timeMs: number,
): Promise<StopOutcome[]> {
  const outcomes: StopOutcome[] = [];
  for (const stop of takeStops(taskFolder, { inside: true }))
    outcomes.push(
      environment?.enter
        ? await runStop(stop, taskFolder, timeMs, environment.enter)
        : { label: stop.label, outcome: "failed" },
    );
  return outcomes;
}

/**
 * A program in a group another live task declared (a heavy run,
 * `LoadLine`) is that task's, never this one's leftover.
 */
export function ownedByOtherTask(
  taskId: string,
  isLive: (owner: string) => boolean,
): HolderOptions["ownedElsewhere"] {
  return (row) => {
    const group = processRoots.readGroups().get(row.group);
    return group !== undefined && group.owner !== taskId && isLive(group.owner);
  };
}

/** The containers of a computer's tasks (`TaskEnvironments`), as a close reads them. */
export type ClosingEnvironments = {
  closing(taskId: string): Promise<ClosingEnvironment | undefined>;
  /** The cloud sandbox an open task has left, until it is deleted. */
  leaving?(taskId: string): Promise<ClosingEnvironment | undefined>;
};

/** What a computer that runs work keeps of its tasks that the sweep reads (`PlacedTasks`). */
export type PlacedTasksPart = {
  folders(task: string): { root: string; work: string; temp: string };
  has(task: string): boolean;
  state(task: string): { closed: boolean };
};

/**
 * The close order's sweep on a computer that runs work (`inf:session:close`;
 * docs/leftover-programs.md, "On a computer that runs work"): the same
 * guards as at the home, with the task's start time the home sent and the
 * tasks still open there as the live ones.
 */
export function placedLeftovers(
  tasks: PlacedTasksPart,
  {
    environments,
    ...timing
  }: {
    stopTimeMs?: number;
    graceMs?: number;
    pauses?: DiskPauses;
    environments?: ClosingEnvironments;
  } = {},
  groups?: Pick<ShellGroups, "take" | "handOn">,
): (
  task: string,
  close: {
    carriedTo?: { task: string; key: string };
    startedAt?: number;
    keeps?: "keep" | "remove";
  },
) => Promise<LeftoversReport> {
  return async (task, { carriedTo, startedAt, keeps }) => {
    const folders = tasks.folders(task);
    const environment = await environments?.closing(task);
    const shells = groups?.take(task);
    return sweepLeftovers({
      taskId: task,
      taskFolder: folders.root,
      ...(environment ? { environment } : {}),
      ...(shells ? { shells } : {}),
      ...(timing.pauses
        ? { endDiskPauses: () => timing.pauses?.end(task, timing.graceMs) ?? Promise.resolve([]) }
        : {}),
      folders: [folders.work, folders.temp],
      ...(keeps ? { keeps } : {}),
      ...(carriedTo
        ? {
            handTo: {
              folder: tasks.folders(carriedTo.task).root,
              key: carriedTo.key,
              shells: (group: number, shell: ShellGroup) =>
                groups?.handOn(group, { ...shell, owner: carriedTo.task }),
            },
          }
        : {}),
      holders: {
        ...(startedAt !== undefined ? { startedAt } : {}),
        ownedElsewhere: ownedByOtherTask(
          task,
          (owner) => tasks.has(owner) && !tasks.state(owner).closed,
        ),
      },
      ...timing,
    });
  };
}

type TasksPart = {
  get(id: string): TaskRecord | undefined;
  note(
    id: string,
    line: string | Said,
    options: { news: boolean; feed?: boolean; data?: Record<string, unknown> },
  ): unknown;
  graph: {
    carrierOf(id: string): TaskRecord | undefined;
    escalatedTo(id: string): string[];
  };
};

const closed = (record: TaskRecord): boolean =>
  record.status === "done" || record.status === "dropped";

/**
 * What decides a closed task's kept jobs, at the home and on every computer
 * that runs work (docs/leftover-programs.md, "A task carried on by another").
 */
export type KeepsDecision = {
  /** The open task that carries the work on: its own close decides them, and it takes the stops. */
  next?: TaskRecord;
  /** What this close does with them: kept while `next` is open, else as the deciding close says. */
  keeps: "keep" | "remove";
};

/**
 * A task closed for its own reason decides its jobs itself. A superseded one
 * leaves them to the task that goes on - its stronger-model retry, or the
 * task it was carried on by, followed through each that was superseded in
 * turn - and one already closed has decided them by its own reason. With no
 * task that goes on, they are removed.
 */
export function keepsDecision(
  tasks: Pick<TasksPart, "get" | "graph">,
  record: TaskRecord,
): KeepsDecision {
  const seen = new Set<string>();
  let last = record;
  while (closed(last) && last.closedReason === "superseded" && !seen.has(last.id)) {
    seen.add(last.id);
    const retry = tasks.graph.escalatedTo(last.id).at(-1);
    const next = retry ? tasks.get(retry) : tasks.graph.carrierOf(last.id);
    if (!next) break;
    last = next;
  }
  if (closed(last)) return { keeps: keepsAtClose(last.closedReason) };
  return { ...(last.id !== record.id ? { next: last } : {}), keeps: "keep" };
}

/** A task that has not started and has no computer yet; one running at the home has started. */
export function unplaced(record: Pick<TaskRecord, "status" | "deviceId">): boolean {
  return record.status === "open" && !record.deviceId;
}

export type LeftoverProgramsOptions = {
  crewmatesDir: string;
  /** The process groups the crew's shell commands here ran in (`ShellGroups`). */
  shellGroups?: Pick<ShellGroups, "of" | "take" | "handOn">;
  /** The home's record of the jobs closes kept running; at `<userData>/kept` when absent. */
  keptJobs?: KeptJobs;
  /**
   * Runs a recorded job's remove where it runs, as Kept running's Remove
   * does (`KeptRunning.remove`), saying how it went; for the jobs left
   * running until a close decided them, which a discard removes.
   */
  removeKept?: (job: KeptJob, say: (text: string) => void) => Promise<{ removed: boolean }>;
  pauses?: DiskPauses;
  environments?: ClosingEnvironments;
  tasks: TasksPart;
  stopTimeMs?: number;
  graceMs?: number;
  log?: (line: string) => void;
};

export function noteLeftovers(
  tasks: Pick<TasksPart, "note">,
  taskId: string,
  report: LeftoversReport,
  /** The computer that runs work whose close order answered it; absent for this computer's own sweep. */
  from?: { computer: string; order: string },
): void {
  if (!reportsAnything(report)) return;
  const kept = leftoversKept(report);
  tasks.note(taskId, leftoversLineSaid(report) ?? leftoversLine(report), {
    // A stop that ran nowhere is news too: what it stops may still run there.
    news:
      kept.stops.length > 0 ||
      kept.programs.length > 0 ||
      (report.leftWith ?? []).some((home) => home.stops.length > 0),
    data: {
      [LEFTOVERS_DATA_KEY]: report,
      leftoversComputerId: from?.computer ?? null,
      ...(from ? { leftoversOrder: from.order } : {}),
      leftoversUnresolved: kept.stops.length > 0 || kept.programs.length > 0,
      ...(report.keptInFile ? { leftoversKeptInFile: true } : {}),
    },
  });
}

/** Programs as a let-go's line names them: each by its name and number, or by its number alone. */
function programsNamed(programs: readonly { pid: number; name: string }[]): string {
  return programs.map(({ pid, name }) => (name ? `${name} (${pid})` : String(pid))).join(", ");
}

/**
 * The one timeline line a let-go writes, saved as a fact (docs/i18n.md,
 * "Saved facts"): what it ended or could not end, and what else still holds
 * the task's folders. A program gone before its end request ended by itself
 * and goes unsaid; a let-go with nothing left to say writes no line.
 */
export function letGoLine(report: LetGoReport): { text: string; said: Said } | undefined {
  const ended = report.programs.filter(
    ({ outcome }) => outcome === "ended" || outcome === "killed",
  );
  const survived = report.programs.filter(({ outcome }) => outcome === "survived");
  const what: SaidPart | undefined =
    ended.length > 0 && survived.length > 0
      ? saidPart("taskLetGoEndedNotEnded", {
          ended: programsNamed(ended),
          survived: programsNamed(survived),
        })
      : ended.length > 0
        ? saidPart("taskLetGoEnded", { programs: programsNamed(ended) })
        : survived.length > 0
          ? saidPart("taskLetGoNotEnded", { programs: programsNamed(survived) })
          : undefined;
  const folders: SaidPart | undefined =
    report.holders === "unreadable"
      ? saidPart("taskLetGoFoldersUnchecked")
      : report.stillRunning.length > 0
        ? saidPart("taskLetGoFoldersInUse", { programs: programsNamed(report.stillRunning) })
        : undefined;
  if (what && folders) return saidLine(said("taskLetGoLineAnd", { what, folders }));
  const only = what ?? folders;
  return only ? saidLine(said("taskLetGoLine", { what: only })) : undefined;
}

/** A let-go's line is news when a program it tried to end survived or another still holds the folders. */
export function noteLetGo(
  tasks: Pick<TasksPart, "note">,
  taskId: string,
  report: LetGoReport,
  computerId: string | null = null,
): void {
  const line = letGoLine(report);
  if (!line) return;
  tasks.note(taskId, line.text, {
    news:
      report.stillRunning.length > 0 ||
      report.programs.some(({ outcome }) => outcome === "survived"),
    data: { said: line.said, [LET_GO_DATA_KEY]: report, leftoversComputerId: computerId },
  });
}

/**
 * The sweep at this computer, one per close. The close begins it as the
 * record closes and waits for it before the working copy goes; the
 * temporary folder's removal waits for it too (`settled`). A task on
 * another computer has its folders swept there (`SessionHost`), but the
 * stops kept in its folder here - registered before it moved, or handed to
 * it before it started there - still run here.
 */
export class LeftoverPrograms {
  private readonly sweeps = new Map<string, Promise<void>>();
  /** The task's last decision on the jobs left running until a close (`decideKept`), which the next waits for. */
  private readonly deciding = new Map<string, Promise<void>>();
  /** The home's record of the jobs closes kept running, which piece 2 lists (`KeptJobs`). */
  readonly keptJobs: KeptJobs;

  constructor(private readonly options: LeftoverProgramsOptions) {
    this.keptJobs = options.keptJobs ?? keptJobsAt(options.crewmatesDir);
  }

  /**
   * Begins the task's sweep once `after` (its crewmate's stop) settles.
   * Begun again for the same task, it answers the sweep already begun.
   */
  begin(taskId: string, after?: Promise<unknown>): Promise<void> {
    const running = this.sweeps.get(taskId);
    if (running) return running;
    const record = this.options.tasks.get(taskId);
    if (!record || !closed(record)) return Promise.resolve();
    const sweep = (async () => {
      await after?.catch(() => undefined);
      await this.sweep(taskId);
    })()
      .catch((caught: unknown) => {
        this.options.log?.(
          `could not stop the leftovers of ${taskId}: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      })
      .finally(() => this.running.delete(taskId));
    this.running.add(taskId);
    this.sweeps.set(taskId, sweep);
    return sweep;
  }

  /**
   * A task still open left this computer: its container goes, once the stops
   * registered inside have run there. Answers what ran, and throws while the
   * container is not gone, for the move to try again.
   */
  async leave(taskId: string): Promise<LeftoversReport | undefined> {
    const environment = await this.options.environments?.closing(taskId);
    if (!environment) return undefined;
    const stops = await runInside(
      join(this.options.crewmatesDir, taskId),
      environment,
      this.options.stopTimeMs ?? STOP_TIME_MS,
    );
    const report: LeftoversReport = { stops, programs: [], holders: "checked" };
    noteLeftovers(this.options.tasks, taskId, report);
    await environment.close();
    return report;
  }

  /**
   * Runs the stops an open task registered in the cloud sandbox it has just
   * left, there. Once: what the task runs in next keeps its own in the same
   * file. The sandbox stays, for the move to delete.
   */
  async stopInLeft(taskId: string): Promise<void> {
    const left = await this.options.environments?.leaving?.(taskId);
    if (!left) return;
    const stops = await runInside(
      join(this.options.crewmatesDir, taskId),
      left,
      this.options.stopTimeMs ?? STOP_TIME_MS,
    );
    noteLeftovers(this.options.tasks, taskId, { stops, programs: [], holders: "checked" });
  }

  settled(taskId: string): Promise<void> {
    return this.sweeps.get(taskId) ?? Promise.resolve();
  }

  /**
   * Every sweep begun so far, settled, with the jobs it kept recorded: a
   * first mate's move waits for them at its stop, so each job is named
   * under the computer it runs on before the record crosses
   * (docs/leftover-programs.md, "A first mate's move").
   */
  async allSettled(): Promise<void> {
    await Promise.all(this.sweeps.values());
  }

  sweeping(taskId: string): boolean {
    return this.running.has(taskId);
  }

  private readonly running = new Set<string>();

  /**
   * A waiting crewmate's client here let go (`CrewSessions.letGoIdleClients`):
   * what its commands left running ends, and the line names what it ended and
   * what still holds its folders (`sweepLetGo`).
   */
  async letGo(taskId: string): Promise<void> {
    const { tasks, shellGroups } = this.options;
    const record = tasks.get(taskId);
    if (!record || closed(record) || !shellGroups) return;
    const report = await sweepLetGo({
      shells: letGoShellsOf(shellGroups, taskId),
      folders: this.foldersOf(record),
      ...((await this.options.environments?.closing(taskId)) ? { inContainer: true } : {}),
      holders: {
        ...(record.startedAt !== null ? { startedAt: record.startedAt } : {}),
        ownedElsewhere: ownedByOtherTask(taskId, (owner) => {
          const other = tasks.get(owner);
          return other !== undefined && !closed(other);
        }),
      },
      ...(this.options.graceMs !== undefined ? { graceMs: this.options.graceMs } : {}),
    });
    noteLetGo(tasks, taskId, report);
  }

  /** Only a task here has its folders here; one on another computer has them swept there. */
  private foldersOf(record: TaskRecord): string[] {
    if (record.deviceId) return [];
    return [
      ...(record.worktreeDir && record.workspaceState === "present" ? [record.worktreeDir] : []),
      join(this.options.crewmatesDir, record.id, TEMP_DIR_NAME),
    ];
  }

  /**
   * What finished tasks left on this Mac, which the notices list and a
   * cleanup look acts on (docs/leftover-programs.md, "What a close leaves").
   * A task counts once its close here has finished its own cleanup.
   */
  leftBehind(runs: LeftBehindOptions["runs"]): LeftBehindHere {
    return leftBehindHere({
      tasksDir: this.options.crewmatesDir,
      closed: (taskId) => {
        const record = this.options.tasks.get(taskId);
        return record !== undefined && closed(record);
      },
      sweeping: (taskId) => this.sweeping(taskId),
      runs,
    });
  }

  private async sweep(taskId: string): Promise<void> {
    const { tasks, crewmatesDir } = this.options;
    const record = tasks.get(taskId);
    if (!record) return;
    const taskFolder = join(crewmatesDir, taskId);
    const { next, keeps } = keepsDecision(tasks, record);
    // A next task on another computer cannot run the stops there: they run here.
    const handTo =
      next && !next.deviceId
        ? {
            folder: join(crewmatesDir, next.id),
            key: next.key || next.id,
            shells: (group: number, shell: ShellGroup) =>
              this.options.shellGroups?.handOn(group, { ...shell, owner: next.id }),
          }
        : undefined;
    // One that runs here takes the kept jobs too. Any other finds them running
    // here, listed under this computer until its own close decides them.
    const takesKeeps = handTo !== undefined && next !== undefined && !unplaced(next);
    const folders = this.foldersOf(record);
    const shells = this.options.shellGroups?.take(taskId);
    // One on another computer has its container there.
    const environment = record.deviceId
      ? undefined
      : await this.options.environments?.closing(taskId);
    const report = await sweepLeftovers({
      taskId,
      taskFolder,
      ...(environment ? { environment } : {}),
      ...(shells ? { shells } : {}),
      ...(this.options.pauses
        ? {
            endDiskPauses: () =>
              this.options.pauses?.end(taskId, this.options.graceMs) ?? Promise.resolve([]),
          }
        : {}),
      folders,
      ...(handTo ? { handTo } : {}),
      keeps: takesKeeps ? "remove" : keeps,
      holders: {
        ...(record.startedAt !== null ? { startedAt: record.startedAt } : {}),
        ownedElsewhere: ownedByOtherTask(taskId, (owner) => {
          const other = tasks.get(owner);
          return other !== undefined && other.status !== "done" && other.status !== "dropped";
        }),
      },
      ...(this.options.stopTimeMs !== undefined ? { stopTimeMs: this.options.stopTimeMs } : {}),
      ...(this.options.graceMs !== undefined ? { graceMs: this.options.graceMs } : {}),
    });
    // What the task registered on a home this one took over from runs only
    // there: the line names it, and each keep is that computer's job, which
    // this close decides as it decides one the task left on a computer it
    // moved off (docs/leftover-programs.md, "A takeover").
    const leftWith = await readStopsLeftWith(taskFolder);
    noteLeftovers(
      tasks,
      taskId,
      leftWith.length
        ? {
            ...report,
            leftWith: leftWith.map((home) => ({
              name: home.name,
              stops: home.stops,
              keeps: home.keeps.map((keep) => keep.label),
            })),
          }
        : report,
    );
    // The line already names each kept job, so a record that cannot be written loses no word of it.
    try {
      this.keptJobs.record(report.kept ?? [], {
        computer: null,
        task: taskId,
        key: record.key,
        ...(next ? { untilClose: true as const } : {}),
      });
      for (const home of leftWith)
        if (home.computer)
          this.keptJobs.record(home.keeps, {
            computer: home.computer,
            task: taskId,
            key: record.key,
            untilClose: true,
          });
    } catch (caught) {
      this.options.log?.(
        `could not record the kept jobs of ${taskId}: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
    if (leftWith.length) await dropStopsLeftWith(taskFolder);
    await this.decideKept(taskId);
  }

  /**
   * Decides the jobs a closed task left running for a close to decide
   * (`KeptJobs.untilClose`): on a computer it moved off while still open, or
   * where it ran when another task carried its work on. One decision at a
   * time per task. Its close sweep asks, and so does a close order there
   * answered after the task closed (`PlacedCloses.closeThere`), whose jobs
   * that sweep could not see yet.
   */
  decideKept(taskId: string): Promise<void> {
    const next = (this.deciding.get(taskId) ?? Promise.resolve())
      .then(async () => {
        const record = this.options.tasks.get(taskId);
        if (!record || !closed(record)) return;
        await this.closeKeptRunning(record);
      })
      .catch((caught: unknown) =>
        this.options.log?.(
          // i18n-exempt: a log line, never shown to a person
          `could not decide the jobs ${taskId} left running: ${caught instanceof Error ? caught.message : String(caught)}`,
        ),
      );
    this.deciding.set(taskId, next);
    void next.finally(() => {
      if (this.deciding.get(taskId) === next) this.deciding.delete(taskId);
    });
    return next;
  }

  /**
   * At start: the closed tasks whose jobs a quit left undecided, since
   * nothing resumes a close sweep the quit cut short.
   */
  decideLeftKept(): Promise<void> {
    const tasks = new Set(
      this.keptJobs
        .list()
        .filter((job) => job.untilClose)
        .map((job) => job.task),
    );
    return Promise.all([...tasks].map((task) => this.decideKept(task))).then(() => undefined);
  }

  /**
   * The task's jobs still waiting for a close (`KeptJobs.untilClose`), decided
   * as `keepsDecision` says: an open task that carries the work on gets them,
   * wherever it runs, and its own close decides them; a keeping close leaves
   * them running for good; any other runs each one's remove where it runs,
   * and one that did not finish stays under Kept running with how it went.
   */
  private async closeKeptRunning(record: TaskRecord): Promise<void> {
    const jobs = this.keptJobs.untilClose(record.id);
    if (jobs.length === 0) return;
    const { next, keeps } = keepsDecision(this.options.tasks, record);
    if (next) {
      this.keptJobs.settle(jobs, { task: next.id, key: next.key || next.id });
      return;
    }
    const remove = this.options.removeKept;
    if (remove && keeps === "remove")
      for (const job of jobs) {
        let said: string | undefined;
        // One that throws, such as a job the captain removed meanwhile, keeps
        // neither the rest nor the settle from going.
        const removed = await remove(job, (text) => {
          said = text;
        }).then(
          (done) => done.removed,
          (caught: unknown) => {
            this.options.log?.(
              // i18n-exempt: a log line, never shown to a person
              `could not remove the kept job "${job.label}" of ${record.id}: ${caught instanceof Error ? caught.message : String(caught)}`,
            );
            return false;
          },
        );
        // One that stays listed is news: it may still run on that computer.
        if (said) this.options.tasks.note(record.id, said, { news: !removed });
      }
    this.keptJobs.settle(jobs);
  }
}

/** The app's own leftover programs, logging to its console. */
export function leftoverProgramsAt(
  crewmatesDir: string,
  keptJobs: KeptJobs,
  tasks: LeftoverProgramsOptions["tasks"],
  removeKept: NonNullable<LeftoverProgramsOptions["removeKept"]>,
  environments: ClosingEnvironments,
  shellGroups: Pick<ShellGroups, "of" | "take" | "handOn">,
): LeftoverPrograms {
  return new LeftoverPrograms({
    crewmatesDir,
    keptJobs,
    removeKept,
    environments,
    shellGroups,
    pauses: diskPausesAt(dirname(crewmatesDir)),
    tasks,
    log: (line) => console.warn(`[leftovers] ${line}`),
  });
}
