import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TERMINALS_PER_COMPUTER } from "@shared/personTerminals";
import { expect, it } from "vitest";
import { askHolder } from "../../../../tests/helpers/holderCaller.mjs";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import type { CallerReading } from "../../placed/loopbackCaller";
import { ShellGroups } from "../../placed/shellGroups";
import { PersonTerminals } from "../personTerminals";
import type { PtyExit, PtyProcess } from "../pty";
import { Terminals } from "../terminals";
import { HeldShells, stopHolders } from "./heldShells";
import { holdTerminals } from "./holder";
import { SERVICE_HOLDERS } from "./holderLine";

// The rules (docs/terminals.md, "The holder"), across every stop, start and
// update of the service: a shell runs on until it exits or a policy ends it;
// what it shows reaches a window that reads on once and in order, and what is
// typed reaches it once; one ask never has two shells, and opens another only once the first ended and the holder
// that remembered it has gone; never a ninth runs; and once a policy turns the
// terminal off, the person quits or the computer is removed, no shell and no
// holder is left; and no program of the crew's is answered.
// Every order of the steps below, up to STEPS of them, runs on the real
// holder, its real link and the real owner, from one short of the limit; only
// the shells are stood in, and what the system says of who connected.

const STEPS = 3;
const AT_ONCE = 64;
const SIZE = { cols: 40, rows: 4 };
const ACTS = [
  "asks for another",
  "asks for the first again",
  "the first shows and hears a line",
  "the first exits",
  "the service restarts",
  "the service comes back updated",
  "the policy turns it off and on",
  "the service restarts to a holder that answers late",
  "the person quits as it starts",
  "a program of the crew's asks",
] as const;
type Act = (typeof ACTS)[number];
const ENDING = new Set<Act>([
  "the first exits",
  "the policy turns it off and on",
  "the person quits as it starts",
]);

function* orders(steps: number): Generator<Act[]> {
  if (!steps) yield [];
  else for (const act of ACTS) for (const rest of orders(steps - 1)) yield [act, ...rest];
}

type Shell = {
  run: string;
  live: boolean;
  /** The holder that ran it is still there. */
  remembered: boolean;
  typed: string;
  shows: (text: string) => void;
  exit: () => void;
};

async function play(order: readonly Act[]): Promise<string | undefined> {
  const dataDir = scratchDir("infinitary-held-");
  const folder = join(dataDir, SERVICE_HOLDERS);
  const shells: Shell[] = [];
  const holding = new Set<Promise<void>>();
  let off = false;
  let builds = 1;
  // One of its shells is known to every holder, so each reads who connects.
  const crew = new ShellGroups();
  crew.add(process.pid, "task");
  let readings: CallerReading[] = [];
  const caller = async () => readings.shift() ?? ({ status: "checked", crew: false } as const);
  const spawn = async ({ env }: { env: NodeJS.ProcessEnv }, mine: Shell[]): Promise<PtyProcess> => {
    let shows: Shell["shows"] = () => {};
    let hear: (exit: PtyExit) => void = () => {};
    const shell: Shell = {
      run: env.RUN ?? "",
      live: true,
      remembered: true,
      typed: "",
      shows: (text) => shows(text),
      exit: () => {
        if (!shell.live) return;
        shell.live = false;
        hear({ exitCode: 0 });
      },
    };
    shells.push(shell);
    mine.push(shell);
    return {
      onData: (to) => {
        shows = to;
      },
      onExit: (to) => {
        hear = to;
      },
      write: (data) => {
        shell.typed += data;
      },
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => shell.exit(),
    };
  };
  let asking = "";
  const service = () => {
    const build = `1.0.${builds}`;
    const held = new HeldShells(
      folder,
      {
        build,
        start: async (at, id) => {
          const mine: Shell[] = [];
          const terminals = new Terminals(
            {},
            { spawn: (program) => spawn(program, mine), inFront: async () => "" },
          );
          const holds = holdTerminals({ folder: at, id, build, terminals, caller });
          holding.add(holds);
          void holds.finally(() => {
            holding.delete(holds);
            for (const shell of mine) shell.remembered = false;
          });
        },
      },
      crew,
    );
    const person = new PersonTerminals(held, {
      off: () => off,
      env: () => ({ SHELL: "/bin/sh", PATH: "/usr/bin:/bin", RUN: asking }),
    });
    return { held, person };
  };
  let now = service();
  const ask = (run: string) => {
    asking = run;
    return now.person.open({ run, folder: homedir(), ...SIZE });
  };
  const restart = async () => {
    now.person.dispose();
    await now.held.dispose({ ends: false });
    now = service();
    await now.person.ready;
  };
  const first = () => shells.find(({ run }) => run === "run-1");
  let after = 0;
  let read = "";
  let shown = "";
  let typed = "";
  const readOn = async () => {
    const chunk = await now.held.read({ run: "run-1", after, waitMs: 0, ...SIZE });
    if (chunk.state === "gone") return;
    after = chunk.to;
    read += chunk.data;
  };
  const wrong = async (): Promise<string | undefined> => {
    const live = shells.filter((shell) => shell.live);
    if (live.length > TERMINALS_PER_COMPUTER) return `${live.length} shells at once`;
    if (new Set(live.map(({ run }) => run)).size !== live.length) return "two shells for one ask";
    const listed = now.person.list().map(({ run }) => run);
    if (
      listed.sort().join() !==
      live
        .map(({ run }) => run)
        .sort()
        .join()
    )
      return `lists ${listed} of ${live.map(({ run }) => run)}`;
    if (first()?.live) await readOn();
    if (first()?.live && read !== shown) return `read ${read} of ${shown}`;
    if ((first()?.typed ?? "") !== typed) return `heard ${first()?.typed} of ${typed}`;
    return undefined;
  };
  try {
    for (let at = 1; at < TERMINALS_PER_COMPUTER; at++) await ask(`run-${at}`);
    let last = TERMINALS_PER_COMPUTER - 1;
    let line = 0;
    for (const [step, act] of order.entries()) {
      const ran = shells.filter((shell) => shell.live);
      if (act === "asks for another") await ask(`run-${++last}`);
      else if (act === "asks for the first again") {
        const before = shells.length;
        const remembered = first()?.remembered;
        await ask("run-1");
        if (remembered && shells.length > before)
          return said(order, step, "a second shell for an ask still remembered");
      } else if (act === "the first shows and hears a line") {
        if (first()?.live) {
          const text = `line ${++line};`;
          shown += text;
          typed += text;
          first()?.shows(text);
          // Typed as the service goes, or to one that stays: either way once.
          await now.held.type("run-1", text);
          await until(() => first()?.typed === typed);
        }
      } else if (act === "the first exits") {
        first()?.exit();
        await until(() => !now.person.has("run-1"));
      } else if (act === "the service restarts") await restart();
      else if (act === "the service comes back updated") {
        builds++;
        await restart();
      } else if (act === "the service restarts to a holder that answers late") {
        readings = [{ status: "unreadable" }, { status: "unreadable" }];
        await restart();
        readings = [];
      } else if (act === "a program of the crew's asks") {
        for (const name of records(folder)) {
          readings = [{ status: "checked", crew: true }];
          const heard = await askHolder(JSON.parse(readFileSync(join(folder, name), "utf8")));
          if (heard.length !== 1) return said(order, step, "a holder answers the crew");
        }
        readings = [];
      } else if (act === "the person quits as it starts") {
        now.person.dispose();
        await now.held.dispose({ ends: false });
        now = service();
        now.person.dispose();
        await now.held.dispose({ ends: true });
        await until(() => holding.size === 0);
        if (shells.some((shell) => shell.live)) return said(order, step, "a shell outlives a quit");
        if (holding.size) return said(order, step, "a holder outlives a quit");
        now = service();
        await now.person.ready;
      } else {
        off = true;
        now.person.policyChanged();
        await until(() => holding.size === 0 && now.person.list().length === 0);
        if (shells.some((shell) => shell.live))
          return said(order, step, "a shell outlives the policy");
        if (holding.size) return said(order, step, "a holder outlives the policy");
        off = false;
      }
      if (!ENDING.has(act))
        if (ran.some((shell) => !shell.live)) return said(order, step, "ended a running shell");
      const fault = await wrong();
      if (fault) return said(order, step, fault);
    }
    now.person.dispose();
    await now.held.dispose({ ends: false });
    await stopHolders(dataDir);
    await until(() => holding.size === 0);
    if (shells.some((shell) => shell.live))
      return said(order, order.length, "a shell outlives removal");
    if (holding.size || records(folder).length)
      return said(order, order.length, "a holder outlives removal");
    return undefined;
  } finally {
    await stopHolders(dataDir);
  }
}

const said = (order: readonly Act[], step: number, fault: string) =>
  `${order.slice(0, step + 1).join(", ")}: ${fault}`;

function records(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

async function until(there: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !there(); turn++)
    await new Promise((next) => setTimeout(next, 5));
}

it("ends no running shell, loses and repeats nothing, runs no ninth shell and leaves none behind, in every order of three steps", async () => {
  const faults: (string | undefined)[] = [];
  const waiting = [...orders(STEPS)];
  const played = waiting.length;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let order = waiting.pop(); order; order = waiting.pop()) faults.push(await play(order));
    }),
  );
  expect(faults.filter(Boolean).slice(0, 5)).toEqual([]);
  expect(played).toBe(ACTS.length ** STEPS);
}, 120_000);
