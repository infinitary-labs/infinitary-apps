import { rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import type { HeldPersonTerminal } from "@shared/personTerminals";
import type { TerminalSize } from "@shared/terminals";
import { runsWithTheApp } from "../../background";
import { writePrivate } from "../../devices/identity";
import { ownBirth } from "../../helper/runHolder";
import { loadGroupExists } from "../../placed/loadGroup";
import { loopbackCaller } from "../../placed/loopbackCaller";
import type { ShellGroup } from "../../placed/shellGroups";
import { windowsJobs } from "../../placed/windowsProcesses";
import { hostPlatform } from "../../platform";
import type { PtyProgram } from "../pty";
import { Terminals } from "../terminals";
import {
  freshNonce,
  HOLDER_PROTOCOL,
  type HolderRecord,
  holderRecordPath,
  JsonLines,
  proof,
  proves,
} from "./holderLine";

/** What a service asks of a holder, by name, and each answer. */
export type HolderAsks = {
  list: () => { run: string; person?: HeldPersonTerminal; ended: boolean }[];
  open: (ask: {
    run: string;
    size: TerminalSize;
    program: PtyProgram;
    person?: HeldPersonTerminal;
  }) => void;
  read: Terminals["read"];
  type: (ask: { run: string; data: string }) => { ok: boolean };
  resize: (ask: { run: string; size: TerminalSize }) => { ok: boolean };
  kill: (ask: { run: string; signal?: string }) => void;
  ended: Terminals["ended"];
  inFront: Terminals["inFront"];
  /** A shell its service started for the crew, or null once that shell's task closed. */
  crew: (ask: { group: number; shell: ShellGroup | null }) => void;
  /** Ends every shell and goes at once, or goes once the last shell ended by itself. */
  leave: (ask: { now: boolean }) => void;
};

/** How long a holder waits for its service to come back, and for another terminal once its last ended. */
export const HOLDER_LEAVE_MS = 15 * 60_000;
/** The waits above are counted in this many looks, so time the computer slept does not count. */
const LOOKS = 60;
/** How long a shell may take to leave once its terminal closed, before it is ended outright. */
const SHELLS_LEAVE_MS = 3000;
/** How long a connection may take to prove itself. */
const PROOF_MS = 5000;
/** How many ended runs are still listed for a service that was away. */
const ENDED_LISTED = 50;

/**
 * Holds this computer's terminals apart from the service that asks for them
 * (docs/terminals.md, "The holder"), so an update or a restart of the service
 * ends none. It decides nothing: which shell runs, for whom and until when is
 * the service's word, and everything typed or shown stays in this memory. It
 * goes by itself once no service came back or nothing runs, so none is left
 * behind. Programs of the service's crew read the key as the service does, so
 * each connection's own program is read too, and the crew's is refused
 * (docs/axi-commands.md, "Never the crew's"). Resolves once every shell ended
 * and its record is gone.
 */
export async function holdTerminals({
  folder,
  id,
  build,
  leaveMs = HOLDER_LEAVE_MS,
  terminals = new Terminals(),
  signal,
  caller = loopbackCaller,
}: {
  folder: string;
  id: string;
  build: string;
  leaveMs?: number;
  terminals?: Terminals;
  /** The system asks this program to stop, as at a sign-out. */
  signal?: AbortSignal;
  /** Reads which program connected; the system's own tables unless a test stands in. */
  caller?: typeof loopbackCaller;
}): Promise<void> {
  const key = freshNonce();
  const path = holderRecordPath(folder, id);
  const runs = new Map<string, { person?: HeldPersonTerminal; ended: boolean }>();
  /** Each service connected now, by its process. */
  const services = new Map<Socket, number>();
  /** The crew's shells, kept while no service is here: what one left running outlives the service too. */
  const crewShells = new Map<number, ShellGroup>();
  let opening = 0;
  let away = 0;
  let idle = 0;
  let resting = false;
  let go: () => void = () => {};
  const going = new Promise<void>((resolve) => {
    go = resolve;
  });

  const quiet = () => opening === 0 && terminals.live() === 0;
  const restIfDone = () => {
    if (resting && quiet()) go();
  };
  const forgetOldest = () => {
    const ended = [...runs].filter(([, run]) => run.ended);
    for (const [run] of ended.slice(0, -ENDED_LISTED)) runs.delete(run);
  };

  const forgetCrew = (group: number) => {
    crewShells.delete(group);
    if (hostPlatform() === "win32") windowsJobs.letGo(group);
  };

  const asks: HolderAsks = {
    list: () =>
      [...runs].map(([run, { person, ended }]) => ({ run, ended, ...(person ? { person } : {}) })),
    open: async ({ run, size, program, person }) => {
      if (runs.has(run)) throw new Error("That run already had a shell.");
      // Listed from now on: a service that restarts while it opens still finds it.
      runs.set(run, { ended: false, ...(person ? { person } : {}) });
      opening++;
      resting = false;
      try {
        await terminals.openProgram(run, size, program, person);
      } catch (error) {
        runs.delete(run);
        throw error;
      } finally {
        opening--;
      }
      const over = terminals.ended(run).then(() => {
        runs.set(run, { ...runs.get(run), ended: true });
        forgetOldest();
        restIfDone();
      });
      runsWithTheApp("note-a-held-shell-once-ended", over);
    },
    read: (ask) => terminals.read(ask),
    type: ({ run, data }) => terminals.type(run, data),
    resize: ({ run, size }) => terminals.resize(run, size),
    kill: ({ run, signal }) => terminals.kill(run, signal),
    ended: (run) => terminals.ended(run),
    inFront: (run) => terminals.inFront(run),
    crew: ({ group, shell }) => {
      if (!shell) return forgetCrew(group);
      crewShells.set(group, shell);
      // A Windows group is a job its service made: opened here too, it is read after that service went.
      if (hostPlatform() === "win32" && shell.started) windowsJobs.adopt(group, shell.started);
    },
    leave: ({ now }) => {
      if (now) go();
      resting = true;
      restIfDone();
    },
  };

  const refuses = async ({ remotePort, localPort }: Socket): Promise<boolean> => {
    const apps = [...new Set(services.values())];
    if (apps.length === 0 && crewShells.size === 0) return false;
    const ends = { clientPort: Number(remotePort), serverPort: Number(localPort) };
    const shells = (group: number) => crewShells.get(group);
    // No process is number 0, so with no service here the shells' groups alone tell.
    const readings = await Promise.all(
      (apps.length > 0 ? apps : [0]).map((appPid) => caller(ends, { appPid, shells })),
    );
    return readings.some(
      (reading) =>
        (reading.status === "checked" && reading.crew) ||
        // Where Linux hides callers every reading fails, a service's own too, so what can be seen decides.
        (reading.status === "unreadable" && !reading.hidden),
    );
  };

  const server = createServer((socket) => {
    const holderNonce = freshNonce();
    const late = setTimeout(() => socket.destroy(), PROOF_MS);
    const line = new JsonLines(socket, ({ nonce, proof: given, pid }) => {
      const serviceNonce = String(nonce);
      if (!proves(given, proof(key, "service", holderNonce, serviceNonce))) {
        socket.destroy();
        return;
      }
      clearTimeout(late);
      const admitted = refuses(socket)
        .catch(() => true)
        .then((refused) => {
          if (refused) socket.destroy();
          if (socket.destroyed) return;
          services.set(socket, Number(pid));
          away = 0;
          line.trusted((ask) => runsWithTheApp("answer-the-service", answer(line, ask)));
          line.say({ proof: proof(key, "holder", holderNonce, serviceNonce) });
        });
      runsWithTheApp("admit-a-service", admitted);
    });
    socket.on("close", () => {
      clearTimeout(late);
      services.delete(socket);
    });
    line.say({ nonce: holderNonce });
  });

  const answer = async (line: JsonLines, { ask, what, of }: Record<string, unknown>) => {
    // What the service tells of its crew is no use of a terminal.
    if (what !== "crew") idle = 0;
    try {
      const reply = Object.hasOwn(asks, String(what)) ? asks[what as keyof HolderAsks] : undefined;
      if (!reply) throw new Error("This holder knows no such ask.");
      line.say({ ask, answer: await (reply as (of: unknown) => unknown)(of) });
    } catch (error) {
      line.say({ ask, failed: (error as Error).message });
    }
  };

  await new Promise<void>((listening, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", listening);
  });
  const birth = ownBirth();
  const record: HolderRecord = {
    protocol: HOLDER_PROTOCOL,
    build,
    pid: process.pid,
    ...(birth ? { birth } : {}),
    port: (server.address() as { port: number }).port,
    key,
    program: process.execPath,
  };
  const looks = setInterval(
    () => {
      away = services.size > 0 ? 0 : away + 1;
      idle = quiet() ? idle + 1 : 0;
      // The system gives an empty group's number to another program.
      for (const group of crewShells.keys()) if (!loadGroupExists(group)) forgetCrew(group);
      if (away >= LOOKS || idle >= LOOKS) go();
    },
    Math.ceil(leaveMs / LOOKS),
  );
  signal?.addEventListener("abort", go, { once: true });
  if (signal?.aborted) go();
  try {
    writePrivate(path, JSON.stringify(record));
    await going;
  } finally {
    clearInterval(looks);
    server.close();
    await endShells(terminals, [...runs.keys()]);
    await rm(path, { force: true });
    for (const socket of services.keys()) socket.end();
  }
}

async function endShells(terminals: Terminals, runs: readonly string[]): Promise<void> {
  const allGone = async () => {
    for (let waited = 0; waited < SHELLS_LEAVE_MS && terminals.live() > 0; waited += 50)
      await new Promise((resolve) => setTimeout(resolve, 50));
  };
  for (const run of runs) terminals.kill(run);
  await allGone();
  if (terminals.live() > 0 && hostPlatform() !== "win32") {
    for (const run of runs) terminals.kill(run, "SIGKILL");
    await allGone();
  }
  terminals.dispose();
}
