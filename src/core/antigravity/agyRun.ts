import { spawn } from "node:child_process";
import { killGroup } from "../jobs/jobManager";
import { windowsJobs } from "../placed/windowsProcesses";
import { hostPlatform } from "../platform";
import type { AgyRun } from "./usageReport";

/** How long a stopped report may take to exit before it is killed. */
export const STOP_GRACE_MS = 2_000;

/** More output than a usage report ever prints: the read stops there. */
const REPORT_OUTPUT_MAX_BYTES = 1024 * 1024;

/** How much of a run's stderr is kept: the sign-in check's refusal is one line. */
const STDERR_KEPT_CHARS = 4096;

/** How one run of the program ended, with what it printed; `stderr` is empty unless the run kept it. */
export type KeptRun = AgyRun & { stderr: string };

/** The program a run starts and the arguments it passes. */
type AgyCommand = { command: string; args: string[] };

/** One run's environment and limits; `keepStderr` keeps the start of what the program prints on stderr. */
type AgyRunLimits = { env: NodeJS.ProcessEnv; waitMs: number; keepStderr?: true };

/**
 * Runs the program once in a process group of its own (on Windows, a job of
 * its own) and answers its exit code and output. When the run ends, by
 * its answer, its time limit or its output limit, the group is stopped whole.
 */
export function runAgy(
  { command, args }: AgyCommand,
  limits: AgyRunLimits,
): Promise<KeptRun | Error> {
  const { env } = limits;
  const windows = hostPlatform() === "win32";
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        env,
        stdio: ["ignore", "pipe", limits.keepStderr ? "pipe" : "ignore"],
        detached: !windows,
        windowsHide: true,
      });
    } catch (caught) {
      resolve(caught instanceof Error ? caught : new Error(String(caught)));
      return;
    }
    // The program may start a tool server before it joins its job; `lead`
    // puts what it already started in the job too. Its answer, the birth of
    // the program that leads the job, ties every later stop to this run.
    const group: RunGroup = {
      child,
      windows,
      led: windows && child.pid ? windowsJobs.lead(child.pid) : undefined,
    };
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    // A program that ignores SIGTERM is killed, and the read ends then even
    // when a program it started still holds its output open: "close" waits
    // for every holder of the pipe, so the pipe is let go here.
    let hard: NodeJS.Timeout | undefined;
    const stop = () => {
      stopGroup(group, "SIGTERM");
      hard ??= setTimeout(() => {
        stopGroup(group, "SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve({ code: null, stdout, stderr });
      }, STOP_GRACE_MS);
      hard.unref?.();
    };
    const timer = setTimeout(stop, limits.waitMs);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > REPORT_OUTPUT_MAX_BYTES) {
        stop();
        return;
      }
      stdout += chunk.toString("utf8");
    });
    // Read to its end, so the program never waits on a full pipe.
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(0, STDERR_KEPT_CHARS);
    });
    child.once("error", (caught) => {
      clearTimeout(timer);
      clearTimeout(hard);
      resolve(caught);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      clearTimeout(hard);
      endLeftovers(group);
      resolve({ code, stdout, stderr });
    });
  });
}

type RunGroup = {
  child: ReturnType<typeof spawn>;
  windows: boolean;
  /** On Windows, the birth `WindowsJobs.lead` answered: the run leads a job of its own. */
  led: string | undefined;
};

/**
 * Stops the run's group. On Windows it ends the job this run leads, by the
 * leader's birth, since Windows may already have given an exited program's
 * number to another program or another owner's job; with no job of its own,
 * or one Windows would not end, only a program that has not exited is ended,
 * with its tree.
 */
function stopGroup(group: RunGroup, signal: NodeJS.Signals): void {
  if (!group.windows) {
    killGroup(group, signal);
    return;
  }
  const pid = group.child.pid;
  if (pid && group.led !== undefined && windowsJobs.end(pid, group.led)) return;
  if (group.child.exitCode === null && group.child.signalCode === null) {
    killGroup(group, signal);
  }
}

/**
 * The program never stops the tool servers it started, even when it exits
 * on its own, and one that ignores its closed input outlives it, so what is
 * left in its group is stopped as the run ends, and killed if it lingers.
 * Windows has no gentler stop, so the run's own job is ended whole at once.
 */
function endLeftovers(group: RunGroup): void {
  if (group.windows) {
    const pid = group.child.pid;
    if (pid && group.led !== undefined) windowsJobs.end(pid, group.led);
    return;
  }
  killGroup(group, "SIGTERM");
  setTimeout(() => killGroup(group, "SIGKILL"), STOP_GRACE_MS).unref?.();
}
