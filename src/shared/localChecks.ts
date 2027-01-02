/**
 * A repository's local checks as the app ran them for a task
 * (docs/project-files.md, "Local checks"): the commands its applied
 * `settings.json` lists, run in order in the task's working copy at one
 * committed version, stopping at the first that fails.
 */

/**
 * How one command of a run ended. `changed-files` is a command that exited 0
 * but left the working copy changed or moved off the commit, such as a
 * formatter: its pass would name files the commit does not hold.
 */
export type LocalCheckOutcome = "passed" | "failed" | "timeout" | "not-started" | "changed-files";

export type LocalCheckStep = {
  command: string;
  outcome: LocalCheckOutcome;
  /** The command's exit status; null when it was stopped or never started. */
  exitCode: number | null;
  ms: number;
};

export type LocalCheckRun = {
  /** The commit the working copy held, clean, for the whole run. */
  commit: string;
  at: number;
  /** How many commands the list held; a run that stopped early holds fewer steps. */
  total: number;
  steps: LocalCheckStep[];
};

/** How many runs a task's record keeps; an older run drops off, since the merge card reads only the newest at its version. */
export const LOCAL_CHECK_RUNS_KEPT = 20;

/** What the newest run at one version says, as the merge card names it. */
export type LocalCheckReading =
  | { kind: "passed"; total: number }
  | { kind: "failed"; step: number; total: number; command: string }
  | { kind: "not-run" };

/** Whether every command of the list ran and passed. */
export function runPassed(run: LocalCheckRun): boolean {
  return run.steps.length === run.total && run.steps.every((step) => step.outcome === "passed");
}

/** The newest run at `commit`, read as passed, failed at a step, or none at that version. */
export function localCheckReading(
  runs: readonly LocalCheckRun[] | undefined,
  commit: string,
): LocalCheckReading {
  const run = (runs ?? []).filter((one) => one.commit === commit).at(-1);
  if (!run) return { kind: "not-run" };
  if (runPassed(run)) return { kind: "passed", total: run.total };
  const failed = run.steps.findIndex((step) => step.outcome !== "passed");
  // A run whose steps all passed but fall short of its list was stopped before its next command.
  const index = failed === -1 ? run.steps.length : failed;
  return {
    kind: "failed",
    step: index + 1,
    total: run.total,
    command: run.steps[index]?.command ?? "",
  };
}
