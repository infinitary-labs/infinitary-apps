import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { HeldPersonTerminal } from "@shared/personTerminals";
import type { TerminalStepResult } from "@shared/terminalStep";
import type { TerminalChunk, TerminalRead, TerminalSize, TerminalStart } from "@shared/terminals";
import { runIdentity } from "../../helper/runHolder";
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
  tidy?: () => void;
};

/** How long a holder just started may take to write its record: a slow disk loads the app first. */
const START_MS = 45_000;
const LOOK_MS = 50;
/** How long a holder has to answer a connection. */
const REACH_MS = 5000;
/** How long a service that goes waits for the holders it ended. */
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
  static reach(id: string, record: HolderRecord): Promise<HolderLink> {
    return new Promise((resolve, reject) => {
      const socket = connect(record.port, "127.0.0.1");
      const refuse = () => {
        clearTimeout(late);
        socket.destroy();
        reject(new HolderGone("The holder did not answer."));
      };
      const late = setTimeout(refuse, REACH_MS);
      socket.once("close", refuse);
      const own = freshNonce();
      let theirs: string | undefined;
      const line = new JsonLines(socket, (said) => {
        if (theirs === undefined) {
          theirs = String(said.nonce);
          line.say({ nonce: own, proof: proof(record.key, "service", theirs, own) });
          return;
        }
        if (!proves(said.proof, proof(record.key, "holder", theirs, own))) return refuse();
        clearTimeout(late);
        socket.off("close", refuse);
        resolve(new HolderLink(id, record, line));
      });
    });
  }

  get reachable(): boolean {
    return this.open;
  }

  ask<K extends keyof HolderAsks>(what: K, ...of: Parameters<HolderAsks[K]>): Promise<Answered<K>> {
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
 * update starts another beside it and the old one goes with its last shell.
 */
export class HeldShells implements Shells {
  private readonly holders = new Map<string, HolderLink>();
  private readonly starts = new Map<string, Promise<TerminalStart>>();
  private readonly runs = new Map<string, HeldRun>();
  private readonly found: Promise<AdoptedTerminal[]>;
  private starting: Promise<HolderLink> | undefined;
  private disposed = false;

  /** `folder` is where its holders keep their records, in the data folder (`HOLDER_FOLDERS`). */
  constructor(
    private readonly folder: string,
    private readonly host: HolderHost,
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
    const ids = holderIds(this.folder);
    const held = await Promise.all(
      ids.map(async (id) => {
        const link = await reachHolder(this.folder, id);
        if (link === "gone") await this.host.forget?.(this.folder, id).catch(() => undefined);
        if (typeof link === "string") return [];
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
    this.host.tidy?.();
    return held.flat(2);
  }

  private take(link: HolderLink): void {
    this.holders.set(link.id, link);
    void link.closed.then(() => {
      this.holders.delete(link.id);
      if (this.disposed) return;
      // Its record goes with it, and one that was ended outright leaves it behind.
      if (holderGone(this.folder, link.id)) {
        rmSync(holderRecordPath(this.folder, link.id), { force: true });
        void this.host.forget?.(this.folder, link.id).catch(() => undefined);
      }
    });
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
    void end.then(() => {
      held.over = true;
      const over = [...this.runs].filter(([, each]) => each.over);
      for (const [old] of over.slice(0, -KEPT)) this.runs.delete(old);
    });
    return end;
  }

  /** The holder of this version, started when there is none. */
  private async own(): Promise<HolderLink> {
    await this.found;
    const there = [...this.holders.values()].find(
      ({ record, resting, reachable }) => reachable && !resting && record.build === this.host.build,
    );
    if (there) return there;
    this.starting ??= this.startOne().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async startOne(): Promise<HolderLink> {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    chmodSync(this.folder, 0o700);
    const id = randomUUID().slice(0, 8);
    const started = this.host.start(this.folder, id);
    let failed: Error | undefined;
    started.catch((error: Error) => {
      failed = error;
    });
    for (let waited = 0; waited < START_MS; waited += LOOK_MS) {
      if (failed) throw failed;
      if (readRecord(this.folder, id)) {
        const link = await reachHolder(this.folder, id);
        if (typeof link === "string") break;
        this.take(link);
        return link;
      }
      await pause(LOOK_MS);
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
      void this.follow(run, link);
    };
    await open().catch((error: unknown) => {
      // It went as it was asked, with nothing left running: another takes its place.
      if (error instanceof HolderGone && !this.disposed) return open();
      throw error;
    });
  }

  /** Asks the holder of `run`, or answers `gone` where nothing holds it any more. */
  private async askOf<K extends keyof HolderAsks>(
    run: string,
    gone: Answered<K>,
    what: K,
    ...of: Parameters<HolderAsks[K]>
  ): Promise<Answered<K>> {
    let held = this.runs.get(run);
    if (!held) {
      await this.found;
      await this.starts.get(run)?.catch(() => undefined);
      held = this.runs.get(run);
    }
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
    void this.askOf<"kill">(run, undefined, "kill", { run, ...(signal ? { signal } : {}) });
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
    void this.found.then(() => {
      for (const link of this.holders.values()) {
        link.resting = true;
        void link.ask("leave", { now: false }).catch(() => undefined);
      }
    });
  }

  async dispose({ ends }: { ends: boolean } = { ends: false }): Promise<void> {
    this.disposed = true;
    if (ends) {
      await this.starting?.catch(() => undefined);
      await endHolders(this.folder, [...this.holders.values()]);
    } else for (const link of this.holders.values()) link.leave();
  }
}

/**
 * Ends every holder of this data folder and the shells in it, from any
 * program of this account: as the computer is removed or Infinitary is reset.
 */
export async function stopHolders(dataDir: string, host?: Partial<HolderHost>): Promise<void> {
  for (const name of HOLDER_FOLDERS) {
    const folder = join(dataDir, name);
    const ids = holderIds(folder);
    const links = await Promise.all(ids.map((id) => reachHolder(folder, id)));
    await endHolders(
      folder,
      links.filter((link) => typeof link !== "string"),
    );
    for (const id of ids) await host?.forget?.(folder, id).catch(() => undefined);
  }
}

async function endHolders(folder: string, links: readonly HolderLink[]): Promise<void> {
  const limit = AbortSignal.timeout(ENDS_MS);
  const late = new Promise<void>((resolve) => {
    limit.addEventListener("abort", () => resolve());
  });
  for (const link of links) void link.ask("leave", { now: true }).catch(() => undefined);
  await Promise.race([Promise.all(links.map((link) => link.closed)), late]);
  for (const link of links) link.leave();
  // Its files go once its program ended, a moment after its goodbye.
  for (let waited = 0; waited < GONE_MS; waited += LOOK_MS) {
    if (links.every(({ record }) => runIdentity(record.pid, record.birth) === false)) break;
    await pause(LOOK_MS);
  }
  for (const { id } of links)
    if (holderGone(folder, id)) rmSync(holderRecordPath(folder, id), { force: true });
}

/** Each holder a file in the folder names, a record or what its start left with the system. */
function holderIds(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return [
    ...new Set(names.flatMap((name) => /^([0-9a-f]{8})\.(json|plist)$/.exec(name)?.[1] ?? [])),
  ];
}

function readRecord(folder: string, id: string): HolderRecord | undefined {
  try {
    return holderRecordSchema.parse(JSON.parse(readFileSync(holderRecordPath(folder, id), "utf8")));
  } catch {
    return undefined;
  }
}

/** Whether nothing runs under a record: its program ended, as at a restart of the computer. */
function holderGone(folder: string, id: string): boolean {
  const record = readRecord(folder, id);
  return !record || runIdentity(record.pid, record.birth) === false;
}

/** The holder `id`, or why it is none: gone for good, or one this version cannot speak to or reach now. */
async function reachHolder(folder: string, id: string): Promise<HolderLink | "gone" | "unread"> {
  if (holderGone(folder, id)) {
    rmSync(holderRecordPath(folder, id), { force: true });
    return "gone";
  }
  const record = readRecord(folder, id);
  if (record?.protocol !== HOLDER_PROTOCOL) return "unread";
  return HolderLink.reach(id, record).catch(() => "unread" as const);
}

/** The program each live holder of a data folder runs from, whose folder must stay while it does. */
export function holderPrograms(dataDir: string): string[] {
  return HOLDER_FOLDERS.map((name) => join(dataDir, name)).flatMap((folder) =>
    holderIds(folder).flatMap((id) =>
      holderGone(folder, id) ? [] : (readRecord(folder, id)?.program ?? []),
    ),
  );
}

function keep<T>(kept: Map<string, T>, run: string, value: T): void {
  kept.set(run, value);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
}
