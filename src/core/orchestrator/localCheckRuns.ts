import {
  LOCAL_CHECK_RUNS_KEPT,
  type LocalCheckRun,
  type LocalCheckStep,
  runPassed,
} from "@shared/localChecks";
import { PROJECT_SETTINGS_PATH } from "@shared/projectFiles";
import type { RepoView } from "@shared/repos";
import { appTool } from "../axi/appToolWords";
import { type BoundedOutcome, runBoundedCommand } from "../jobs/boundedCommand";
import { crewmateJobEndWake } from "../jobs/jobManager";
import type { TaskRecord } from "../storage/taskRecords";
import type { ChangeEvidenceUpdate } from "../tasks/taskDeliveries";
import { runsInAsSaved } from "../tasks/taskRunsIn";
import { placeOf } from "../tasks/taskRunsOn";
import { checkoutOf } from "../workspace/git";

/**
 * Runs a repository's local checks for a crewmate (docs/project-files.md,
 * "Local checks") and records the run on its task: the sole writer of
 * `TaskDelivery.localChecks`.
 */

/** Each command may run this long; a test suite can take many minutes. */
export const LOCAL_CHECK_TIME_LIMIT_MS = 30 * 60_000;
/** The last bytes of a command's output kept to hand back, both streams together. */
const OUTPUT_TAIL_BYTES = 16_000;
/** How much of a failed command's output the answer quotes. */
const ANSWER_TAIL_CHARS = 4_000;

/**
 * The local check run in flight for each task: at most one, since each run
 * saves onto the task's record. A task's end stops its run and everything
 * that run started, as it stops the task's jobs, and the app's quit stops
 * every run, since on macOS and Linux a check's process group would outlive
 * the app.
 */
export class LocalChecksRunning {
  private readonly runs = new Map<
    string,
    { controller: AbortController; at: number; commit?: string }
  >();
  private quitting = false;

  /** `changed` hears a task's run start at a commit or end, which the merge card's strip reads. */
  constructor(private readonly changed: (taskId: string) => void = () => {}) {}

  /**
   * A signal the task's stop or the quit ends, for the run started `at`, or
   * undefined while the task's run goes on or after the quit.
   */
  begin(
    taskId: string,
    at: number,
  ): { signal: AbortSignal; at: (commit: string) => void; done: () => void } | undefined {
    if (this.quitting || this.runs.has(taskId)) return undefined;
    const run: { controller: AbortController; at: number; commit?: string } = {
      controller: new AbortController(),
      at,
    };
    this.runs.set(taskId, run);
    return {
      signal: run.controller.signal,
      at: (commit) => {
        run.commit = commit;
        this.changed(taskId);
      },
      done: () => {
        if (this.runs.get(taskId) !== run) return;
        this.runs.delete(taskId);
        // After the quit nothing draws again.
        if (run.commit && !this.quitting) this.changed(taskId);
      },
    };
  }

  /** The commit the task's run is at, once its working copy was read. */
  runningAt(taskId: string): string | undefined {
    return this.runs.get(taskId)?.commit;
  }

  has(taskId: string): boolean {
    return this.runs.has(taskId);
  }

  stop(taskId: string): void {
    this.runs.get(taskId)?.controller.abort();
  }

  /**
   * The quit: every run stops, and none starts or tells its end after it.
   * Answers each stopped run's end, for its task's lane to keep across the
   * restart (`localChecksEndWake`).
   */
  stopAll(now: number): { taskId: string; end: LocalChecksEnd }[] {
    this.quitting = true;
    return [...this.runs].map(([taskId, { controller, at }]) => {
      controller.abort();
      return { taskId, end: { at, ms: now - at, quit: true } };
    });
  }

  get quit(): boolean {
    return this.quitting;
  }
}

export type LocalCheckDeps = {
  tasks: {
    get(id: string): TaskRecord | undefined;
    delivery: { recordChangeEvidence(id: string, facts: ChangeEvidenceUpdate): void };
  };
  repos: { get(id: string): RepoView | undefined };
  now: () => number;
  running: LocalChecksRunning;
};

/**
 * How a started run ended, told once: `answer` is what the crewmate reads,
 * recorded for the merge card. A run its task's stop (`stopped`) or the
 * app's quit (`quit`) ended records nothing.
 */
export type LocalChecksEnd = { at: number; ms: number } & (
  | { passed: boolean; answer: string }
  | { stopped: true }
  | { quit: true }
);

/**
 * A run's end as the crewmate hears a background job's: kept once by the
 * run's start, with the answer its call would have given as the job's
 * output, exit 0 when every command passed; a run the quit cut is told at
 * the next start as a job the quit stopped.
 */
export function localChecksEndWake(taskId: string, end: LocalChecksEnd) {
  const passed = "passed" in end ? end.passed : undefined;
  return crewmateJobEndWake({
    jobId: `local-checks-${end.at}`,
    ownerId: taskId,
    command: appTool("run_local_checks"),
    exitCode: passed === undefined ? null : passed ? 0 : 1,
    durationMs: end.ms,
    tail: "answer" in end ? end.answer : "",
    startedAt: end.at,
    ...("stopped" in end ? { outcome: "stopped" as const } : {}),
    ...("quit" in end ? { interrupted: "quit" as const } : {}),
  });
}

/** The local checks the task's repository's applied file lists, or undefined for none. */
export function localChecksOf(
  record: TaskRecord | undefined,
  repos: LocalCheckDeps["repos"],
): readonly string[] | undefined {
  const commands = record?.repoId
    ? repos.get(record.repoId)?.fileSettings?.settings.localChecks
    : undefined;
  return commands?.length ? commands : undefined;
}

/**
 * Whether the app runs this task's local checks: its working copy is the
 * home's own and its commands run in no container, virtual machine or cloud
 * sandbox, as its place (`placeOf`) says. Where they run elsewhere, a listed
 * command from the task's branch would run on the home outside the isolation
 * the person chose, so neither the tool, its brief line nor the merge card's
 * state is served there.
 */
export function localChecksRunHere(
  record: TaskRecord,
  reads: Pick<LocalCheckDeps, "repos"> & { tasks: Pick<LocalCheckDeps["tasks"], "get"> },
): boolean {
  const repo = record.repoId ? reads.repos.get(record.repoId) : undefined;
  const place = placeOf(record, {
    task: (id) => reads.tasks.get(id),
    repo: (id) => reads.repos.get(id),
  });
  return !record.deviceId && runsInAsSaved(record, repo, place) === null;
}

/** The local checks the app runs for this task, or undefined where it runs none. */
export function localChecksServed(
  record: TaskRecord | undefined,
  reads: Parameters<typeof localChecksRunHere>[1],
): readonly string[] | undefined {
  if (!record) return undefined;
  return localChecksRunHere(record, reads) ? localChecksOf(record, reads.repos) : undefined;
}

function seconds(ms: number): string {
  return `${Math.max(0, Math.round(ms / 1000))} s`;
}

/** A command's step, or undefined for one its task's stop or the quit ended. */
function stepOf(command: string, ran: BoundedOutcome, ms: number): LocalCheckStep | undefined {
  if (ran.kind === "exited")
    return { command, outcome: ran.code === 0 ? "passed" : "failed", exitCode: ran.code, ms };
  if (ran.kind === "timeout") return { command, outcome: "timeout", exitCode: null, ms };
  if (ran.kind === "failed") return { command, outcome: "not-started", exitCode: null, ms };
  return undefined;
}

// i18n-exempt: answers served to the crewmate's model, never shown to a person
const SAID = {
  passed: (step: LocalCheckStep) => `passed in ${seconds(step.ms)}`,
  timeout: () => `was stopped after ${seconds(LOCAL_CHECK_TIME_LIMIT_MS)}, its time limit`,
  notStarted: () => "could not start",
  changedFiles: (step: LocalCheckStep) =>
    `exited 0 after ${seconds(step.ms)} but changed the working copy`,
  exited: (step: LocalCheckStep) =>
    `${step.exitCode === null ? "was ended by a signal" : `exited with ${step.exitCode}`} after ${seconds(step.ms)}`,
  noTask: "This task is not on the record; nothing ran.",
  noList: `This project's applied ${PROJECT_SETTINGS_PATH} lists no localChecks, so there is nothing to run. A list on your branch applies only after the captain merges or applies it.`,
  elsewhere:
    "This task's working copy is on another computer, or its commands run in a container or virtual machine or in a cloud sandbox, where local checks do not run yet; nothing ran.",
  running: `Your local checks are already running; their result comes to you as a background job's end. Nothing new started. Call ${appTool("run_local_checks")} again only after that result, for a new commit.`,
  unreadable: "The task's working copy could not be read with git; nothing ran.",
  dirty: `The working copy holds changes that are not committed. A local check's result is recorded against a commit, so commit or remove them first, then call ${appTool("run_local_checks")} again; nothing ran.`,
  started: (total: number, short: string) =>
    `Started your ${total} local checks at ${short}. Their result comes to you as a background job's end when the run ends, and the merge card shows it then. Meanwhile your other commands work, opening your change and showing its merge card included. Change nothing in this working copy until the result comes - no edits, new files, commits or checkouts - since the run reads it and a change fails the check that sees it.`,
  allPassed: (total: number, short: string) =>
    `All ${total} local checks passed at ${short}, recorded for the merge card:`,
  failed: (step: number, total: number, short: string) =>
    `Local check ${step} of ${total} failed at ${short}, recorded for the merge card; the commands after it did not run:`,
  lastOutput: "Its last output:",
  again: `Nothing retries. Fix the cause, commit, and call ${appTool("run_local_checks")} again: it runs the list from the first command.`,
};

function stepWords(step: LocalCheckStep): string {
  if (step.outcome === "passed") return SAID.passed(step);
  if (step.outcome === "timeout") return SAID.timeout();
  if (step.outcome === "not-started") return SAID.notStarted();
  if (step.outcome === "changed-files") return SAID.changedFiles(step);
  return SAID.exited(step);
}

/**
 * Starts the applied list in the task's working copy at its committed head
 * and answers at once, so the crewmate's other commands go on while it runs;
 * `tell` hears its end. Refuses, starting and recording nothing, when the
 * project lists none, a run of the task's is already going or the working
 * copy holds uncommitted changes.
 */
export async function startLocalChecks(
  deps: LocalCheckDeps,
  taskId: string,
  tell: (end: LocalChecksEnd) => void,
): Promise<string> {
  const record = deps.tasks.get(taskId);
  if (!record) return SAID.noTask;
  const commands = localChecksOf(record, deps.repos);
  if (!commands) return SAID.noList;
  if (!localChecksRunHere(record, deps)) return SAID.elsewhere;
  const at = deps.now();
  // Taken before the working copy is read, so two calls never both start.
  const tracked = deps.running.begin(taskId, at);
  if (!tracked) return SAID.running;
  const dir = record.worktreeDir;
  const before = await checkoutOf(dir).catch(() => undefined);
  if (!before || before.dirty || tracked.signal.aborted) {
    tracked.done();
    return before?.dirty ? SAID.dirty : SAID.unreadable;
  }
  tracked.at(before.head);
  void runList(deps, taskId, dir, commands, before.head, at, tracked.signal)
    .then((ran) => {
      tracked.done();
      if (deps.running.quit) return;
      tell(ran ? { at, ms: deps.now() - at, ...ran } : { at, ms: deps.now() - at, stopped: true });
    })
    .catch((caught: unknown) => {
      tracked.done();
      console.warn("[local-checks] a run failed:", caught);
    });
  return SAID.started(commands.length, before.head.slice(0, 7));
}

/**
 * Runs `commands` in order, stopping at the first that fails, and records
 * the run; nothing retries. Answers undefined, recording nothing, when the
 * task's stop or the quit ended it.
 */
async function runList(
  deps: LocalCheckDeps,
  taskId: string,
  dir: string,
  commands: readonly string[],
  head: string,
  at: number,
  signal: AbortSignal,
): Promise<{ passed: boolean; answer: string } | undefined> {
  const run: LocalCheckRun = { commit: head, at, total: commands.length, steps: [] };
  let failedOutput = "";
  for (const command of commands) {
    const started = deps.now();
    const ran = await runBoundedCommand(command, {
      cwd: dir,
      owner: taskId,
      errors: true,
      tail: true,
      endOnExit: true,
      outputLimit: OUTPUT_TAIL_BYTES,
      timeLimitMs: LOCAL_CHECK_TIME_LIMIT_MS,
      signal,
    });
    let step = stepOf(command, ran, deps.now() - started);
    if (!step || signal.aborted) return undefined;
    if (step.outcome === "passed") {
      const after = await checkoutOf(dir);
      if (!after || after.dirty || after.head !== head)
        step = { ...step, outcome: "changed-files" };
    }
    run.steps.push(step);
    if (step.outcome !== "passed") {
      failedOutput = ran.kind === "exited" ? ran.output : "";
      break;
    }
  }
  // Read again now: the record may have changed in the minutes the run took.
  const kept = [...(deps.tasks.get(taskId)?.delivery?.localChecks ?? []), run].slice(
    -LOCAL_CHECK_RUNS_KEPT,
  );
  deps.tasks.delivery.recordChangeEvidence(taskId, { localChecks: kept });
  const short = run.commit.slice(0, 7);
  const lines = run.steps.map((step, index) => `${index + 1}. ${step.command}: ${stepWords(step)}`);
  if (runPassed(run))
    return { passed: true, answer: [SAID.allPassed(run.total, short), ...lines].join("\n") };
  const tail = failedOutput.trimEnd().slice(-ANSWER_TAIL_CHARS);
  return {
    passed: false,
    answer: [
      SAID.failed(run.steps.length, run.total, short),
      ...lines,
      ...(tail ? [SAID.lastOutput, "```", tail, "```"] : []),
      SAID.again,
    ].join("\n"),
  };
}
