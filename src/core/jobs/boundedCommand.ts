import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { hostEnv } from "../hostEnv";
import { processRoots } from "../placed/processRoots";
import { windowsJobs } from "../placed/windowsProcesses";
import { hostPlatform } from "../platform";
import { asTaskProgram } from "../taskPrograms";
import { killGroup } from "./killTree";

/** How long an `endOnExit` run waits, after its command exited, for its output to close. */
const EXIT_GRACE_MS = 2_000;

/**
 * How a command the person saved ended: it exited with what it printed, it
 * could not start, it ran past its time limit, it printed past its output
 * limit, or its caller gave up on it.
 */
export type BoundedOutcome =
  | { kind: "exited"; code: number | null; output: string }
  | { kind: "failed" }
  | { kind: "timeout" }
  | { kind: "too-much" }
  | { kind: "aborted" };

const SAVED_COMMAND_ENV = "INFINITARY_SAVED_COMMAND";

/**
 * The one line the system shell is given on macOS and Linux. `eval` reads the
 * command as `-c` would, and the shell fills the command in before `unset`
 * runs, so what the command starts never inherits the variable.
 */
// i18n-exempt: a shell line the app runs, never shown to a person.
const SAVED_COMMAND_LINE = `eval "unset ${SAVED_COMMAND_ENV}; $${SAVED_COMMAND_ENV}"`;

/**
 * Runs a command the person saved (a custom connection's token command, an
 * allowance reader, a reporting setup's header command) once, taking no input
 * and discarding standard error. It runs from their home folder with
 * `hostEnv()`, or with `env` in the folder the app runs in. On macOS and
 * Linux the shell takes it from its environment, through one fixed line. On
 * Windows it is the shell's own line, since `cmd.exe` expands variables once:
 * those a command names would stay as written if it came out of another.
 *
 * Its time and output are bounded: at either limit, or on `signal`,
 * everything it started is stopped - its process group, or on Windows its
 * whole tree through taskkill, since killing cmd.exe alone leaves the program
 * it started running - and the run ends then, even while a program that left
 * the group still holds the output open. It never rejects.
 *
 * A project's local check (`localCheckRuns.ts`) runs in a working copy
 * (`cwd`), keeps what it writes to standard error beside its output
 * (`errors`), and may print far more than anyone reads, so with `tail` it
 * keeps only the last `outputLimit` bytes instead of being stopped there.
 * It runs for its task (`owner`) as every task program does: under the
 * crew's memory ceiling, in the task's group on Linux and inside the crew
 * job on Windows, and owned by the task; what it leaves running ends when it
 * closes (../taskPrograms.ts, docs/windows.md, "Task programs under one
 * memory ceiling"). With `endOnExit` it ends when its own command exits,
 * not when every copy of its output closes: a program it left running, such
 * as a server started with `&`, holds the output open, so the run would
 * otherwise wait out its time limit.
 */
export function runBoundedCommand(
  command: string,
  limits: {
    timeLimitMs: number;
    outputLimit: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    errors?: boolean;
    tail?: boolean;
    owner?: string;
    endOnExit?: boolean;
  },
): Promise<BoundedOutcome> {
  return new Promise((settle) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Declared before `done`, which removes it, since a spawn that throws
    // settles before anything else here runs.
    let aborted = () => {};
    const done = (outcome: BoundedOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener("abort", aborted);
      settle(outcome);
    };
    const windows = hostPlatform() === "win32";
    let child: ReturnType<typeof spawn>;
    const owner = limits.owner;
    let led: string | undefined;
    let release = () => {};
    try {
      const env = limits.env ?? hostEnv();
      const options = {
        cwd: limits.cwd ?? (limits.env ? undefined : homedir()),
        env: windows ? env : { ...env, [SAVED_COMMAND_ENV]: command },
        detached: !windows,
        // A program run every few minutes must not flash a console window.
        windowsHide: true,
        stdio: ["ignore", "pipe", limits.errors ? "pipe" : "ignore"] as [
          "ignore",
          "pipe",
          "pipe" | "ignore",
        ],
      };
      // `/bin/sh -c`, as Node's `shell: true` runs it elsewhere, started first
      // for Linux's out-of-memory killer and in the task's group.
      const task =
        owner && !windows
          ? asTaskProgram("/bin/sh", ["-c", SAVED_COMMAND_LINE], hostPlatform(), {
              owner,
              label: command,
            })
          : undefined;
      child = task
        ? spawn(task.file, task.args, options)
        : spawn(windows ? command : SAVED_COMMAND_LINE, [], { ...options, shell: true });
      if (owner && child.pid !== undefined) {
        release = processRoots.add(child.pid, owner);
        if (windows) led = windowsJobs.lead(child.pid, undefined, { owner, label: command });
      }
    } catch {
      done({ kind: "failed" });
      return;
    }
    // A task's command ends with its group: what it left running in the
    // background would otherwise outlive the run and its task, and on
    // Windows its job would stay saved in the crew job for the app's life.
    let over = false;
    const ended = () => {
      if (over) return;
      over = true;
      release();
      if (owner) killGroup({ child, windows, ...(led === undefined ? {} : { led }) }, "SIGKILL");
    };
    const chunks: Buffer[] = [];
    let bytes = 0;
    const stop = (outcome: BoundedOutcome) => {
      chunks.length = 0;
      killGroup({ child, windows, ...(led === undefined ? {} : { led }) }, "SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      done(outcome);
    };
    aborted = () => stop({ kind: "aborted" });
    timer = setTimeout(() => stop({ kind: "timeout" }), limits.timeLimitMs);
    limits.signal?.addEventListener("abort", aborted, { once: true });
    if (limits.signal?.aborted) aborted();
    const take = (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      chunks.push(chunk);
      if (bytes <= limits.outputLimit) return;
      if (!limits.tail) {
        stop({ kind: "too-much" });
        return;
      }
      const kept = Buffer.concat(chunks).subarray(bytes - limits.outputLimit);
      chunks.length = 0;
      chunks.push(kept);
      bytes = kept.length;
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.once("error", () => {
      ended();
      done({ kind: "failed" });
    });
    const exited = (code: number | null) => {
      ended();
      const output = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      child.stdout?.destroy();
      child.stderr?.destroy();
      done({ kind: "exited", code, output });
    };
    child.once("close", exited);
    if (limits.endOnExit)
      child.once("exit", (code) => {
        // Stopping the group ends what it left running, which lets the output
        // close with everything written; a program that left the group keeps
        // it open, so the run ends after a short wait with what came so far.
        ended();
        const grace = setTimeout(() => exited(code), EXIT_GRACE_MS);
        child.once("close", () => clearTimeout(grace));
      });
  });
}
