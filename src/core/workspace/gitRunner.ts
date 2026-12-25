import { performance } from "node:perf_hooks";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { type GitProcessOptions, runGitProcess } from "./gitProcess";
import { errorOf, type GitRunChild, type GitRunParent } from "./gitRunMessages";

/**
 * How long after one start of the process that runs git the next may come.
 * One that keeps ending then costs a start a minute, not one for every git.
 */
export const GIT_RUNNER_RESTART_MS = 60_000;

type Run = (file: string, args: readonly string[], options: GitProcessOptions) => Promise<string>;

export type GitRunnerOptions = {
  restartMs: number;
  /** A clock in milliseconds that never goes back. */
  now: () => number;
  /** Runs one git from this process. */
  here: Run;
  log: (line: string) => void;
};

type Pending = {
  cmd: string;
  resolve: (stdout: string) => void;
  reject: (error: Error) => void;
  signal: AbortSignal | undefined;
  unwatch: () => void;
};

/**
 * Starts the app's gits from a small process of their own (`gitRunProcess.ts`)
 * on Linux. Node starts a child there with `fork`, which copies the page
 * tables of the process that asks and holds its thread until the child's
 * program loads, so each start from the app's own process, hundreds of
 * megabytes large, held the window. The small process pays that instead, and
 * this one sends a message. A Mac starts a child with `posix_spawn`, which
 * copies nothing, and Windows has no fork: neither has such a process.
 *
 * - Until the process says it is ready, while there is none and after
 *   `retire`, a git starts from this process, so none waits for it.
 * - A git whose caller notes its number (`onStart`) starts from this process:
 *   a message would bring that number after git had begun, and an app that
 *   ended in between would leave a git no note names.
 * - A git is asked for once: one the process held when it ended fails, since
 *   it may already have changed the repository, and is never run again here.
 */
export class GitRunner {
  private child: HostChildProcess | undefined;
  private ready = false;
  private retired = false;
  private openedAt = 0;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly spawner: HostChildSpawner,
    private readonly options: GitRunnerOptions = {
      restartMs: GIT_RUNNER_RESTART_MS,
      now: () => performance.now(),
      here: runGitProcess,
      log: (line) => console.warn(`[git] ${line}`),
    },
  ) {
    // Now rather than at the first git: this start is a fork as well, and the app is small yet.
    this.open();
  }

  run(file: string, args: readonly string[], options: GitProcessOptions): Promise<string> {
    if (
      !this.child &&
      !this.retired &&
      this.options.now() - this.openedAt >= this.options.restartMs
    )
      this.open();
    const { signal, onStart, ...sent } = options;
    const child = this.ready && !this.retired ? this.child : undefined;
    if (!child || onStart || signal?.aborted) return this.options.here(file, args, options);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // Sent before it is held: `retire` would wait for ever for one held and never sent.
      post(child, { type: "run", id, file, args, options: sent, stoppable: signal !== undefined });
      const stop = () => post(child, { type: "stop", id });
      this.pending.set(id, {
        cmd: [file, ...args].join(" "),
        resolve,
        reject,
        signal,
        unwatch: () => signal?.removeEventListener("abort", stop),
      });
      signal?.addEventListener("abort", stop, { once: true });
    });
  }

  /** Takes no more gits, and ends the process once those it holds have ended. */
  retire(): void {
    this.retired = true;
    this.endIfDone();
  }

  private open(): void {
    this.openedAt = this.options.now();
    let child: HostChildProcess;
    try {
      child = this.spawner.spawn();
    } catch (error) {
      // i18n-exempt: a line of the app's own log
      this.options.log(`the process that runs git did not start: ${String(error)}`);
      return;
    }
    this.child = child;
    child.onMessage((message) => {
      if (this.child === child) this.hear(message as GitRunChild);
    });
    child.onExit((code) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.ready = false;
      // i18n-exempt: a line of the app's own log
      if (!this.retired) this.options.log(`the process that runs git ended (${code})`);
      for (const id of [...this.pending.keys()]) {
        const run = this.take(id);
        run?.reject(
          Object.assign(new Error(`Command failed: ${run.cmd}\nthe process that runs git ended`), {
            code: null,
            killed: false,
            signal: null,
            cmd: run.cmd,
            stdout: "",
            stderr: "",
          }),
        );
      }
    });
  }

  private hear(message: GitRunChild): void {
    if (message.type === "ready") {
      this.ready = true;
      return;
    }
    const run = this.take(message.id);
    if (message.type === "done") run?.resolve(message.stdout);
    else run?.reject(errorOf(message.failure, run.signal));
    this.endIfDone();
  }

  private take(id: number): Pending | undefined {
    const run = this.pending.get(id);
    this.pending.delete(id);
    run?.unwatch();
    return run;
  }

  private endIfDone(): void {
    if (this.retired && this.pending.size === 0) this.child?.kill();
  }
}

function post(child: HostChildProcess, message: GitRunParent): void {
  child.postMessage(message);
}

let runner: GitRunner | undefined;

/**
 * Takes the host's process for running git as the one every git of `git.ts`
 * goes through; a host with none (`HostCapabilities.gitRunProcess`) leaves
 * them starting from this process. Answers how to let it go: gits asked for
 * after that start from this process again.
 */
export function adoptGitRunner(spawner: HostChildSpawner | undefined): () => void {
  runner?.retire();
  const adopted = spawner ? new GitRunner(spawner) : undefined;
  runner = adopted;
  return () => {
    adopted?.retire();
    if (runner === adopted) runner = undefined;
  };
}

/** Runs one git through the adopted process, or from this one where there is none. */
export const runGitApart: Run = (file, args, options) =>
  runner ? runner.run(file, args, options) : runGitProcess(file, args, options);
