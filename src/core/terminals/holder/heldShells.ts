import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { HeldPersonTerminal } from "@shared/personTerminals";
import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import type { TerminalStepResult } from "@shared/terminalStep";
import type { TerminalChunk, TerminalRead, TerminalSize, TerminalStart } from "@shared/terminals";
import { background, runsWithTheApp } from "../../background";
import { runIdentity } from "../../helper/runHolder";
import type { ShellGroups } from "../../placed/shellGroups";
import { hostPlatform } from "../../platform";
import type { PtyProgram } from "../pty";
import type { AdoptedTerminal, Shells } from "../shells";
import type { HolderAsks } from "./holder";
import {
  freshNonce,
  HOLDER_FOLDERS,
  HOLDER_PROTOCOL,
  type HolderRecord,
  holderRecordPath,
  holderRecordSchema,
  JsonLines,
  proof,
  proves,
} from "./holderLine";

/** How a computer starts a holder that outlives the service asking for it (`./startHolder.ts`). */
export type HolderHost = {
  /** The app version whose holder opens this service's new terminals. */
  build: string;
  /** Starts a holder that writes its record as `id` in `folder`. */
  start: (folder: string, id: string) => Promise<void>;
  /** Takes away what starting `id` left with the system, once it is gone. */
  forget?: (folder: string, id: string) => Promise<void>;
  /** Takes away the app's copies no holder runs from any more. */
  tidy?: () => Promise<void>;
};

/** How long a holder just started may take to write its record: a slow disk loads the app first. */
const START_MS = 45_000;
const LOOK_MS = 50;
/** How long a holder has to answer a connection, beside what it reads first. */
const REACH_MS = 5000;
/**
 * How long a holder may read which program connected before it answers: the
 * connection's own end, a reading of every program already under way, and the
 * next one. Hanging up sooner would throw each slow reading away.
 */
const CALLER_READ_MS = 3 * RESOURCE_READ_TIMEOUT_MS;
/** How long a start tries a holder that runs and does not answer, as on a busy computer, and how often. */
const FIND_MS = 60_000;
const AGAIN_MS = 500;
/** How long a holder told to end, or one still starting, is waited for. */
const ENDS_MS = 6000;
/** How long a holder that said goodbye may take to end. */
const GONE_MS = 2000;
/** How many runs' starts, and how many ended runs, are remembered. */
const KEPT = 200;

class HolderGone extends Error {}

type HeldRun = { link: HolderLink; end: Promise<TerminalStepResult>; over: boolean };

type Answered<K extends keyof HolderAsks> = Awaited<ReturnType<HolderAsks[K]>>;

/** One holder this service reached. */
class HolderLink {
  private next = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (answer: unknown) => void; reject: (error: Error) => void }
  >();
  private open = true;
  /** It was told to go once its last shell ends, so nothing new opens there. */
  resting = false;
  readonly closed: Promise<void>;

  private constructor(
    readonly id: string,
    readonly record: HolderRecord,
    private readonly line: JsonLines,
  ) {
    line.trusted(({ ask, answer, failed }) => {
      const waits = this.waiting.get(Number(ask));
      this.waiting.delete(Number(ask));
      if (typeof failed === "string") waits?.reject(new Error(failed));
      else waits?.resolve(answer);
    });
    this.closed = new Promise((resolve) => {
      const gone = () => {
        this.open = false;
        // i18n-exempt: read by the service alone
        for (const { reject } of this.waiting.values())
          reject(new HolderGone("The holder is gone."));
        this.waiting.clear();
        resolve();
      };
      if (line.socket.destroyed) gone();
      else line.socket.once("close", gone);
    });
  }

  /** Connects, and hands it nothing before it proved it wrote the record. */
  static reach(
    id: string,
    record: HolderRecord,
    readMs: number,
  ): Promise<HolderLink | "late" | "foreign"> {
    return new Promise((resolve) => {
      const socket = connect(record.port, "127.0.0.1");
      const give = (up: "late" | "foreign") => {
        clearTimeout(late);
        socket.destroy();
        resolve(up);
      };
      const unanswered = () => give("late");
      let late = setTimeout(unanswered, REACH_MS);
      socket.once("close", unanswered);
      const own = freshNonce();
      let theirs: string | undefined;
      const line = new JsonLines(socket, (said) => {
        if (theirs === undefined) {
          theirs = String(said.nonce);
          const given = proof(record.key, "service", theirs, own);
          line.say({ nonce: own, proof: given, pid: process.pid });
          clearTimeout(late);
          late = setTimeout(unanswered, REACH_MS + readMs);
          return;
        }
        if (!proves(said.proof, proof(record.key, "holder", theirs, own))) return give("foreign");
        clearTimeout(late);
        socket.off("close", unanswered);
        resolve(new HolderLink(id, record, line));
      });
    });
  }

  get reachable(): boolean {
    return this.open;
  }

  ask<K extends keyof HolderAsks>(what: K, ...of: Parameters<HolderAsks[K]>): Promise<Answered<K>> {
    // i18n-exempt: read by the service alone
    if (!this.open) return Promise.reject(new HolderGone("The holder is gone."));
    const ask = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(ask, { resolve: resolve as (answer: unknown) => void, reject });
      this.line.say({ ask, what, of: of[0] });
    });
  }

  /** Lets go of it; what it holds runs on. */
  leave(): void {
    this.line.socket.end();
    this.line.socket.unref();
  }
}

/**
 * This computer's shells, held by a program of their own (docs/terminals.md,
 * "The holder"). Each start takes up the ones an earlier service left there,
 * and one version's holder opens only that version's new terminals, so an
 * update starts another beside it and the old one goes once nothing has run
 * in it for a while.
 */
export class HeldShells implements Shells {
  private readonly holders = new Map<string, HolderLink>();
  private readonly starts = new Map<string, Promise<TerminalStart>>();
  private readonly runs = new Map<string, HeldRun>();
  private readonly found: Promise<AdoptedTerminal[]>;
  private starting: Promise<HolderLink> | undefined;
  private disposed = false;

  /**
   * `folder` is where its holders keep their records, in the data folder
   * (`HOLDER_FOLDERS`); `crew` the shells this service starts for its crew,
   * whose programs a holder refuses.
   */
  constructor(
    private readonly folder: string,
    private readonly host: HolderHost,
    private readonly crew?: Pick<ShellGroups, "follow">,
  ) {
    this.found = this.find().catch((error: Error) => {
      console.warn(`[terminals] could not read what still runs: ${error.message}`);
      return [];
    });
  }

  adopted(): Promise<AdoptedTerminal[]> {
    return this.found;
  }

  private async find(): Promise<AdoptedTerminal[]> {
    const ids = await holderIds(this.folder);
    const held = await Promise.all(
      ids.map(async (id) => {
        const link = await this.reachOnceItAnswers(id);
        if (typeof link === "string") {
          // Nothing reaches its terminals any more, so they end as the person is told they did.
          if (!this.disposed) await this.forget(id);
          return [];
        }
        const runs = await link.ask("list").catch(() => []);
        if (this.disposed) {
          link.leave();
          return [];
        }
        this.take(link);
        return Promise.all(
          runs.map(async ({ run, person, ended }): Promise<AdoptedTerminal[]> => {
            const end = this.follow(run, link);
            if (!person) return [];
            return [{ terminal: person, ...(ended ? { end: await end } : {}) }];
          }),
        );
      }),
    );
    await this.host.tidy?.();
    return held.flat(2);
  }

  /** The holder `id`, tried again while its program runs: its terminals are lost only once it is. */
  private async reachOnceItAnswers(id: string): ReturnType<typeof reachHolder> {
    const until = Date.now() + FIND_MS;
    for (;;) {
      const link = await reachHolder(this.folder, id);
      if (link !== "late" || this.disposed || Date.now() >= until) return link;
      await pause(AGAIN_MS);
    }
  }

  private take(link: HolderLink): void {
    this.holders.set(link.id, link);
    const unfollow = this.crew?.follow((group, shell) => {
      background.start(
        "tell-a-holder-of-the-crew",
        link.ask("crew", { group, shell }).catch(() => undefined),
      );
    });
    const gone = link.closed.then(async () => {
      unfollow?.();
      this.holders.delete(link.id);
      if (!this.disposed) await this.forget(link.id);
    });
    runsWithTheApp("forget-a-holder-once-gone", gone);
  }

  /** Clears away what a holder out of reach leaves: its program if it still runs, its record and its start. */
  private async forget(id: string): Promise<void> {
    await endProgram(this.folder, id);
    if (await holderGone(this.folder, id))
      await this.host.forget?.(this.folder, id).catch(() => undefined);
  }

  /** Knows `run` to be held by `link`, and hears its end from now, so it outlasts the holder. */
  private follow(run: string, link: HolderLink): Promise<TerminalStepResult> {
    const end = link
      .ask("ended", run)
      .catch((): TerminalStepResult | Promise<TerminalStepResult> =>
        // The service is going: its next start asks again.
        this.disposed ? new Promise(() => {}) : { status: "unknown" },
      );
    const held: HeldRun = { link, end, over: false };
    this.runs.set(run, held);
    const over = end.then(() => {
      held.over = true;
      const ended = [...this.runs].filter(([, each]) => each.over);
      for (const [old] of ended.slice(0, -KEPT)) this.runs.delete(old);
    });
    runsWithTheApp("note-a-run-once-ended", over);
    return end;
  }

  /** The holder of this version, started when there is none. */
  private async own(): Promise<HolderLink> {
    await this.found;
    const there = [...this.holders.values()].find(
      ({ record, resting, reachable }) => reachable && !resting && record.build === this.host.build,
    );
    if (there) return there;
    // i18n-exempt: read by the service alone
    if (this.disposed) throw new Error("The service is going.");
    this.starting ??= this.startOne().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async startOne(): Promise<HolderLink> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await chmod(this.folder, 0o700);
    const id = randomUUID().slice(0, 8);
    // Its own time, as long as Windows takes to copy the app first, is none of the wait.
    await this.host.start(this.folder, id);
    for (const until = Date.now() + START_MS; Date.now() < until; await pause(LOOK_MS)) {
      if (!(await readRecord(this.folder, id))) continue;
      const link = await reachHolder(this.folder, id);
      if (link === "late") continue;
      if (typeof link === "string") break;
      this.take(link);
      return link;
    }
    throw new Error("What holds this computer's terminals did not start.");
  }

  start(run: string, begin: () => Promise<TerminalStart>): Promise<TerminalStart> {
    const asked = this.starts.get(run);
    if (asked) return asked;
    const start = this.found.then(() =>
      // Started before a restart that parted it from its answer.
      this.runs.has(run) ? ({ status: "started" } as const) : begin(),
    );
    keep(this.starts, run, start);
    return start;
  }

  async openProgram(
    run: string,
    size: TerminalSize,
    program: PtyProgram,
    person?: HeldPersonTerminal,
  ): Promise<void> {
    const ask = { run, size, program, ...(person ? { person } : {}) };
    const open = async () => {
      const link = await this.own();
      if (this.disposed) throw new Error("The service is going.");
      await link.ask("open", ask);
      runsWithTheApp("follow-a-terminal", this.follow(run, link));
    };
    await open().catch((error: unknown) => {
      // It went as it was asked, with nothing left running: another takes its place.
      if (error instanceof HolderGone && !this.disposed) return open();
      throw error;
    });
  }

  /** What holds `run`, once what ran before and its own start are known. */
  private async holding(run: string): Promise<HeldRun | undefined> {
    if (!this.runs.has(run)) {
      await this.found;
      await this.starts.get(run)?.catch(() => undefined);
    }
    return this.runs.get(run);
  }

  /** Asks the holder of `run`, or answers `gone` where nothing holds it any more. */
  private async askOf<K extends keyof HolderAsks>(
    run: string,
    gone: Answered<K>,
    what: K,
    ...of: Parameters<HolderAsks[K]>
  ): Promise<Answered<K>> {
    const held = await this.holding(run);
    if (!held) return gone;
    return held.link.ask(what, ...of).catch(() =>
      // The shell runs on as this service goes, so nothing here says it is gone.
      this.disposed ? new Promise<never>(() => {}) : gone,
    );
  }

  read(ask: TerminalRead): Promise<TerminalChunk> {
    return this.askOf<"read">(ask.run, { state: "gone" }, "read", ask);
  }

  type(run: string, data: string): Promise<{ ok: boolean }> {
    return this.askOf<"type">(run, { ok: false }, "type", { run, data });
  }

  resize(run: string, size: TerminalSize): Promise<{ ok: boolean }> {
    return this.askOf<"resize">(run, { ok: false }, "resize", { run, size });
  }

  kill(run: string, signal?: string): void {
    const killed = this.holding(run)
      .then((held) => held?.link.ask("kill", { run, ...(signal ? { signal } : {}) }))
      .catch(() => undefined);
    background.start("end-a-held-terminal", killed);
  }

  inFront(run: string): Promise<string | null> {
    return this.askOf<"inFront">(run, null, "inFront", run);
  }

  async ended(run: string): Promise<TerminalStepResult> {
    await this.found;
    const start = await this.starts.get(run)?.catch(() => undefined);
    if (start && start.status !== "started") return start;
    return this.runs.get(run)?.end ?? { status: "unknown" };
  }

  rest(): void {
    const rested = this.found.then(() =>
      Promise.all(
        [...this.holders.values()].map((link) => {
          link.resting = true;
          return link.ask("leave", { now: false }).catch(() => undefined);
        }),
      ),
    );
    background.start("rest-the-terminal-holders", rested);
  }

  async dispose({ ends }: { ends: boolean } = { ends: false }): Promise<void> {
    this.disposed = true;
    if (ends) {
      if (this.starting) await within(ENDS_MS, this.starting);
      // It reads the folder itself, so one the start had not taken up yet ends too.
      await endHolders(this.folder, this.holders);
    } else for (const link of this.holders.values()) link.leave();
  }
}

/**
 * Ends every holder of this data folder and the shells in it, from any
 * program of this account: as the computer is removed or Infinitary is reset.
 * `forget` takes away what starting each left with the system.
 */
export async function stopHolders(dataDir: string, forget?: HolderHost["forget"]): Promise<void> {
  for (const name of HOLDER_FOLDERS) {
    const folder = join(dataDir, name);
    const ids = await holderIds(folder);
    await endHolders(folder, new Map());
    for (const id of ids) await forget?.(folder, id).catch(() => undefined);
  }
}

/**
 * Ends each holder in `folder`: as asked over its link, `reached` already or
 * not, and otherwise its program, which a slow reading is not waited for.
 */
async function endHolders(folder: string, reached: ReadonlyMap<string, HolderLink>): Promise<void> {
  const ids = new Set([...(await holderIds(folder)), ...reached.keys()]);
  await Promise.all(
    [...ids].map(async (id) => {
      const link = reached.get(id) ?? (await reachHolder(folder, id, 0));
      if (typeof link !== "string") {
        const left = link.ask("leave", { now: true }).then(() => link.closed);
        await within(ENDS_MS, left);
        link.leave();
        // Windows keeps a running program's files, and a holder ends a moment after its goodbye.
        if (hostPlatform() === "win32") await programEnds(link.record, GONE_MS);
      }
      await endProgram(folder, id);
    }),
  );
}

/**
 * Ends the program a record still names, for a holder nothing can ask, and
 * clears the record. A holder that left as asked took its record with it. It
 * ends its shells itself when the system asks it to stop, and has to be ended
 * outright when it does not answer that either.
 */
async function endProgram(folder: string, id: string): Promise<void> {
  const record = await readRecord(folder, id);
  // Never by a number alone, which another program may have by now, nor this one, as where a test holds.
  if (record?.birth && record.pid !== process.pid)
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (runIdentity(record.pid, record.birth) !== true) break;
      try {
        process.kill(record.pid, signal);
      } catch {
        break;
      }
      if (await programEnds(record, ENDS_MS + GONE_MS)) break;
    }
  if (await holderGone(folder, id)) await rm(holderRecordPath(folder, id), { force: true });
}

/** Whether the program a record names is over within `ms`. */
async function programEnds({ pid, birth }: HolderRecord, ms: number): Promise<boolean> {
  for (const until = Date.now() + ms; Date.now() < until; await pause(LOOK_MS))
    if (runIdentity(pid, birth) === false) return true;
  return false;
}

/** Waits for `what` to settle either way, and no longer than `ms`. */
const within = (ms: number, what: Promise<unknown>): Promise<unknown> =>
  Promise.race([what.catch(() => undefined), pause(ms, undefined, { ref: false })]);

/** Each holder a file in the folder names, a record or what its start left with the system. */
async function holderIds(folder: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  return [
    ...new Set(names.flatMap((name) => /^([0-9a-f]{8})\.(json|plist)$/.exec(name)?.[1] ?? [])),
  ];
}

async function readRecord(folder: string, id: string): Promise<HolderRecord | undefined> {
  try {
    const text = await readFile(holderRecordPath(folder, id), "utf8");
    return holderRecordSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** Whether nothing runs under a record: its program ended, as at a restart of the computer. */
async function holderGone(folder: string, id: string): Promise<boolean> {
  const record = await readRecord(folder, id);
  return !record || runIdentity(record.pid, record.birth) === false;
}

/** The holder `id`, or why it is none: gone for good, late to answer, or none this version can speak to. */
async function reachHolder(
  folder: string,
  id: string,
  readMs = CALLER_READ_MS,
): Promise<HolderLink | "gone" | "late" | "foreign"> {
  if (await holderGone(folder, id)) {
    await rm(holderRecordPath(folder, id), { force: true });
    return "gone";
  }
  const record = await readRecord(folder, id);
  return record?.protocol === HOLDER_PROTOCOL ? HolderLink.reach(id, record, readMs) : "foreign";
}

/** The program each live holder of a data folder runs from, whose folder must stay while it does. */
export async function holderPrograms(dataDir: string): Promise<string[]> {
  const programs: string[] = [];
  for (const name of HOLDER_FOLDERS) {
    const folder = join(dataDir, name);
    for (const id of await holderIds(folder)) {
      const record = await readRecord(folder, id);
      if (record && runIdentity(record.pid, record.birth) !== false) programs.push(record.program);
    }
  }
  return programs;
}

function keep<T>(kept: Map<string, T>, run: string, value: T): void {
  kept.set(run, value);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
}
