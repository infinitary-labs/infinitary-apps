/**
 * The process that starts the app's gits on Linux (outside report #2086: each
 * child the app starts there holds its main thread until the child's program
 * loads). The real `GitRunner`, with the test playing that process, the
 * events that reach the app and the clock.
 *
 * Its rules, checked over every order of up to five events:
 * - a git asked for starts at most once, and always starts unless the process
 *   given it had already ended or its caller had already stopped it;
 * - it ends once, in whatever order the process answers: in git's own answer,
 *   or in a failure when the process ended under it;
 * - its caller's stop reaches the process that holds it, for that git alone,
 *   and the failure carries that caller's reason, unless the process ends
 *   before it answers the stop: the git then fails as any the process held;
 * - gits one process is given are given in the order asked, from when it has
 *   said it is ready until `retire`;
 * - a process is ended after `retire`, and only once it holds no git;
 * - two processes never start less than the restart wait apart.
 */
import { describe, expect, it } from "vitest";
import type { HostChildProcess } from "../host";
import type { GitRunChild, GitRunParent } from "./gitRunMessages";
import { GitRunner } from "./gitRunner";

const RESTART_MS = 1_000;

/** One process the runner started, as the test plays it. */
type Played = {
  startedAt: number;
  saidReady: boolean;
  /** Ended, whether or not the app has heard so yet. */
  ended: boolean;
  heardEnd: boolean;
  /** The gits it was given, in order; each leaves `holds` once answered. */
  given: string[];
  holds: { id: number; name: string; stoppable: boolean; stopped: boolean }[];
  tell: (message: GitRunChild) => void;
  tellEnd: () => void;
};

type Asked = {
  name: string;
  ends: string[];
  /** Given to a process that had ended without the app knowing. */
  lost: boolean;
  /** Which caller asked for it, where that caller can stop it. */
  caller: number | undefined;
  /** Its caller's stop came before it was asked for, or while a live process held it. */
  stopped: "before" | "held" | undefined;
};

const reasonOf = (caller: number | undefined) => `caller ${caller} left`;

function play(events: readonly Event[]) {
  let clock = 0;
  const processes: Played[] = [];
  const asked: Asked[] = [];
  const startedHere: string[] = [];
  const faults: string[] = [];
  // A caller of its own for each stoppable git, in the order asked. They leave in that order too, a
  // caller's stop coming before its git is asked for when more have left than have asked.
  const callers = events.map(() => new AbortController());
  let asking = 0;
  let leaving = 0;
  let retired = false;

  const spawn = (): HostChildProcess => {
    const own: Played = {
      startedAt: clock,
      saidReady: false,
      ended: false,
      heardEnd: false,
      given: [],
      holds: [],
      tell: () => {},
      tellEnd: () => {},
    };
    processes.push(own);
    return {
      pid: processes.length,
      postMessage: (sent) => {
        const message = sent as GitRunParent;
        if (message.type === "stop") {
          const held = own.holds.find(({ id }) => id === message.id);
          if (held && !own.ended) held.stopped = held.stoppable;
          return;
        }
        const name = message.args.join(" ");
        if (!own.saidReady) faults.push(`${name} was given to a process that was not ready`);
        if (retired) faults.push(`${name} was given to a process after retire`);
        if (own.ended) {
          const lost = asked.find((git) => git.name === name);
          if (lost) lost.lost = true;
          return;
        }
        own.given.push(name);
        own.holds.push({ id: message.id, name, stoppable: message.stoppable, stopped: false });
      },
      onMessage: (listener) => {
        own.tell = listener;
      },
      onExit: (listener) => {
        own.tellEnd = () => listener(0);
      },
      kill: () => {
        if (own.holds.length > 0) faults.push(`process ${processes.length} was ended with a git`);
        own.ended = true;
      },
    };
  };

  const runner = new GitRunner(
    { spawn },
    {
      restartMs: RESTART_MS,
      now: () => clock,
      here: async (_file, args, { signal }) => {
        if (signal?.aborted) throw new Error("aborted", { cause: signal.reason });
        startedHere.push(args.join(" "));
        return `${args.join(" ")} ran here`;
      },
      log: () => {},
    },
  );

  const ask = (caller?: number) => {
    const signal = caller === undefined ? undefined : callers[caller]?.signal;
    const git: Asked = {
      name: `git ${asked.length}`,
      ends: [],
      lost: false,
      caller,
      stopped: signal?.aborted ? "before" : undefined,
    };
    asked.push(git);
    runner.run("git", [git.name], { env: {}, maxBuffer: 1, ...(signal ? { signal } : {}) }).then(
      (stdout) => git.ends.push(stdout),
      (error: Error) =>
        git.ends.push(error.cause === undefined ? error.message : `stopped: ${error.cause}`),
    );
  };
  const current = () => processes.at(-1);
  const answer = (which: "oldest" | "newest") => {
    const own = current();
    if (!own || own.ended) return;
    const held = which === "oldest" ? own.holds.shift() : own.holds.pop();
    if (!held) return;
    own.tell(
      held.stopped
        ? {
            type: "failed",
            id: held.id,
            failure: { kind: "Error", message: "aborted", fields: { code: "ABORT_ERR" } },
          }
        : { type: "done", id: held.id, stdout: `${held.name} ran apart` },
    );
  };
  const hearEnd = () => {
    const own = current();
    if (!own?.ended || own.heardEnd) return;
    own.heardEnd = true;
    own.tellEnd();
  };
  const happen: Record<Event, () => void> = {
    ask: () => ask(),
    askStoppable: () => ask(asking++),
    stop: () => {
      const caller = leaving++;
      const own = current();
      const git = asked.find((one) => one.caller === caller);
      if (git && !own?.ended && own?.holds.some(({ name }) => name === git.name))
        git.stopped = "held";
      callers[caller]?.abort(reasonOf(caller));
    },
    ready: () => {
      const own = current();
      if (!own || own.ended || own.saidReady) return;
      own.saidReady = true;
      own.tell({ type: "ready" });
    },
    answer: () => answer("oldest"),
    answerNewest: () => answer("newest"),
    die: () => {
      const own = current();
      if (own) own.ended = true;
    },
    hearEnd,
    wait: () => {
      clock += RESTART_MS;
    },
    retire: () => {
      retired = true;
      runner.retire();
    },
  };
  for (const event of events) happen[event]();
  while (current()?.holds.length && !current()?.ended) answer("oldest");
  hearEnd();
  return { processes, asked, startedHere, faults };
}

const EVENTS = [
  "ask",
  "askStoppable",
  "stop",
  "ready",
  "answer",
  "answerNewest",
  "die",
  "hearEnd",
  "wait",
  "retire",
] as const;
type Event = (typeof EVENTS)[number];

/** Every order of up to `most` events. */
function* orders(most: number, before: readonly Event[] = []): Generator<readonly Event[]> {
  yield before;
  if (before.length === most) return;
  for (const event of EVENTS) yield* orders(most, [...before, event]);
}

/** What one play did that the rules above refuse. */
function broken(events: readonly Event[], played: ReturnType<typeof play>): string[] {
  const { processes, asked, startedHere, faults } = played;
  const found = [...faults];
  const givenTo = processes.flatMap(({ given }) => given);
  for (const { name, ends, lost, caller, stopped } of asked) {
    const starts = [...givenTo, ...startedHere].filter((started) => started === name).length;
    if (starts !== (lost || stopped === "before" ? 0 : 1))
      found.push(`${name} started ${starts} times`);
    const here = startedHere.includes(name);
    const allowed = [
      stopped ? `stopped: ${reasonOf(caller)}` : here ? `${name} ran here` : `${name} ran apart`,
    ];
    const cut = `Command failed: git ${name}\nthe process that runs git ended`;
    if (lost || processes.some(({ holds }) => holds.some((held) => held.name === name)))
      allowed.splice(0, 1, cut);
    if (ends.length !== 1 || !allowed.includes(ends[0] ?? ""))
      found.push(`${name} ended as ${JSON.stringify(ends)}`);
  }
  for (const [index, { given, startedAt, ended }] of processes.entries()) {
    const inOrder = asked.map(({ name }) => name).filter((name) => given.includes(name));
    if (given.join() !== inOrder.join()) found.push(`process ${index} was given ${given}`);
    const previous = processes[index - 1];
    if (previous && startedAt - previous.startedAt < RESTART_MS)
      found.push(`process ${index} started too soon`);
    if (events.includes("retire") && !ended) found.push(`process ${index} outlived retire`);
  }
  return found;
}

describe("the process that starts the app's gits", () => {
  it("keeps every rule in every order of up to five events", async () => {
    let plays = 0;
    let batch: { events: readonly Event[]; played: ReturnType<typeof play> }[] = [];
    const check = async () => {
      // Every promise a play left has settled once the queue behind them runs.
      await new Promise((resolve) => setImmediate(resolve));
      for (const { events, played } of batch) {
        const found = broken(events, played);
        if (found.length > 0) expect({ events, found }).toEqual({ events, found: [] });
      }
      batch = [];
    };
    for (const events of orders(5)) {
      batch.push({ events, played: play(events) });
      if (++plays % 2_000 === 0) await check();
    }
    await check();
    expect(plays).toBe(1 + 10 + 10 ** 2 + 10 ** 3 + 10 ** 4 + 10 ** 5);
  });

  it("fails a git that cannot be sent to the process, which still ends after retire", async () => {
    let tell: (message: GitRunChild) => void = () => {};
    let ended = false;
    const runner = new GitRunner({
      spawn: () => ({
        pid: 1,
        // What Electron throws for a message it cannot copy to the other process.
        postMessage: () => {
          throw new Error("An object could not be cloned.");
        },
        onMessage: (listener) => {
          tell = listener;
        },
        onExit: () => {},
        kill: () => {
          ended = true;
        },
      }),
    });
    tell({ type: "ready" });
    await expect(runner.run("git", ["status"], { env: {}, maxBuffer: 1 })).rejects.toThrow(
      "An object could not be cloned.",
    );
    runner.retire();
    expect(ended).toBe(true);
  });

  it("starts each git here when no process can be started", async () => {
    let tries = 0;
    let clock = 0;
    const here: string[] = [];
    const runner = new GitRunner(
      {
        spawn: () => {
          tries += 1;
          throw new Error("spawn EAGAIN");
        },
      },
      {
        restartMs: RESTART_MS,
        now: () => clock,
        here: async (_file, args) => {
          here.push(args.join(" "));
          return "";
        },
        log: () => {},
      },
    );
    const run = (name: string) => runner.run("git", [name], { env: {}, maxBuffer: 1 });
    await run("first");
    await run("second");
    expect(tries).toBe(1);
    clock = RESTART_MS;
    await run("third");
    expect({ tries, here }).toEqual({ tries: 2, here: ["first", "second", "third"] });
  });
});
