import type { HeldPersonTerminal } from "@shared/personTerminals";
import type { TerminalStepResult } from "@shared/terminalStep";
import {
  TERMINAL_KEPT_LINES,
  type TerminalChunk,
  type TerminalRead,
  type TerminalSize,
  type TerminalStart,
} from "@shared/terminals";
import type { SerializeAddon } from "@xterm/addon-serialize";
import type { Terminal } from "@xterm/headless";
import { inFrontOf, runningIn } from "./inFront";
import { type PtyExit, type PtyProcess, type PtyProgram, spawnPty } from "./pty";
import type { Shells } from "./shells";
import { TerminalLog, WholeSequences } from "./terminalLog";
import { TypedText } from "./typedText";

/** A shell's exit status and the end of its output. */
type TerminalEnd = Extract<TerminalStepResult, { status: "ran" }>;
/** What a terminal the person opened for themselves adds to a step's. */
export type OwnShell = {
  /** The command in front of the shell, empty at its prompt, or undefined where nothing tells. */
  running: () => string | undefined;
};
type Screen = { terminal: Terminal; serialize: SerializeAddon };

export type TerminalLimits = {
  /** The characters of output kept to read again; further back a window gets a snapshot. */
  logChars: number;
  /** The most one read answers. */
  chunkChars: number;
  /** Undrawn output at which the shell waits, and at which it goes on. */
  pauseAt: number;
  resumeAt: number;
  /** How long an ended terminal's screen stays for a window still reading it. */
  endedMs: number;
};

const LIMITS: TerminalLimits = {
  logChars: 4 * 1024 * 1024,
  chunkChars: 256 * 1024,
  pauseAt: 512 * 1024,
  resumeAt: 128 * 1024,
  endedMs: 10 * 60_000,
};
/** What starts and looks into a shell; a test stands in its own. */
export type TerminalSystem = {
  spawn: typeof spawnPty;
  /** The command in front of a shell, empty at its prompt, or null where nothing tells. */
  inFront: typeof inFrontOf;
};

/** How often a waiting read looks at the command in front of a shell the person opened. */
const RUNNING_LOOK_MS = 500;
/** Starts and results wait for a first mate out of reach; the newest this many stay. */
const KEPT = 50;

class HeldTerminal {
  private readonly whole = new WholeSequences();
  private readonly log: TerminalLog;
  private readonly typed = new TypedText();
  /** How much of the log the kept screen has drawn. */
  private drawn = 0;
  private paused = false;
  private closed = false;
  private waiting = new Set<() => void>();

  constructor(
    readonly process: PtyProcess,
    private readonly screen: Screen,
    private size: TerminalSize,
    private readonly limits: TerminalLimits,
    private readonly ended: (end: TerminalEnd) => void,
    /** Set for a terminal the person opened, whose lines go as it ends. */
    private readonly own: OwnShell | undefined,
  ) {
    this.log = new TerminalLog(limits.logChars);
    // The kept screen alone answers what a program asks a terminal, such as where the cursor is.
    screen.terminal.onData((answer) => process.write(answer));
    process.onData((piece) => this.wrote(this.whole.take(piece)));
    process.onExit((exit) => this.exited(exit));
  }

  private wrote(text: string): void {
    if (!text) return;
    this.log.append(text, this.size);
    this.screen.terminal.write(text, () => {
      this.drawn += text.length;
      if (this.paused && this.log.end - this.drawn <= this.limits.resumeAt) {
        this.paused = false;
        this.process.resume();
      }
    });
    if (!this.paused && this.log.end - this.drawn > this.limits.pauseAt) {
      this.paused = true;
      this.process.pause();
    }
    this.wake();
  }

  private exited({ exitCode, signal }: PtyExit): void {
    this.wrote(this.whole.rest());
    this.drawnUp(() => {
      if (this.closed) return;
      this.closed = true;
      // A shell a signal ended is reported with status 0, which would read as a command that worked.
      const exit = signal ? 128 + signal : exitCode;
      this.ended({
        status: "ran",
        exit,
        output: this.own ? "" : this.typed.tail(this.screen.terminal),
      });
      this.wake();
    });
  }

  /** Runs `then` once the kept screen has drawn everything written before this call. */
  private drawnUp(then: () => void): void {
    this.screen.terminal.write("", then);
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = new Set();
    for (const go of waiting) go();
  }

  async read(ask: TerminalRead): Promise<TerminalChunk> {
    if (this.nothingFor(ask) && ask.waitMs > 0)
      await new Promise<void>((resolve) => {
        const go = () => {
          clearTimeout(timer);
          clearInterval(look);
          this.waiting.delete(go);
          resolve();
        };
        const timer = setTimeout(go, ask.waitMs);
        const look = this.own
          ? setInterval(() => {
              if (!this.nothingFor(ask)) go();
            }, RUNNING_LOOK_MS)
          : undefined;
        this.waiting.add(go);
      });
    return this.answer(ask);
  }

  private nothingFor({ after, cols, rows, running }: TerminalRead): boolean {
    return (
      !this.closed &&
      after === this.log.end &&
      cols === this.size.cols &&
      rows === this.size.rows &&
      (!this.own || running === this.own.running())
    );
  }

  private running(): { running?: string } {
    const running = this.closed ? undefined : this.own?.running();
    return running === undefined ? {} : { running };
  }

  private answer({ after }: TerminalRead): TerminalChunk {
    const { terminal, serialize } = this.screen;
    // Further back than the log goes, or past its end: a window from another run of this number.
    if (after < this.log.start || after > this.log.end)
      return {
        state: this.stateAt(this.drawn),
        snapshot: true,
        from: 0,
        to: this.drawn,
        data: serialize.serialize({ scrollback: TERMINAL_KEPT_LINES }),
        cols: terminal.cols,
        rows: terminal.rows,
        ...this.running(),
      };
    const next = this.log.read(after, this.limits.chunkChars) ?? {
      data: "",
      to: after,
      ...this.size,
    };
    return {
      state: this.stateAt(next.to),
      snapshot: false,
      from: after,
      ...next,
      ...this.running(),
    };
  }

  private stateAt(to: number): "open" | "ended" {
    return this.closed && to === this.log.end ? "ended" : "open";
  }

  type(data: string): boolean {
    if (this.closed) return false;
    this.drawnUp(() => {
      if (this.closed) return;
      // Only a step's end is read back without what was typed, so nothing else notes it.
      if (!this.own) this.typed.note(this.screen.terminal, data);
      this.process.write(data);
    });
    return true;
  }

  resize({ cols, rows }: TerminalSize): boolean {
    if (this.closed) return false;
    if (cols === this.size.cols && rows === this.size.rows) return true;
    try {
      this.process.resize(cols, rows);
    } catch {
      // The shell ended a moment before its exit was heard.
      return false;
    }
    this.size = { cols, rows };
    this.drawnUp(() => this.screen.terminal.resize(cols, rows));
    this.wake();
    return true;
  }

  kill(signal?: string): void {
    if (!this.closed) this.process.kill(signal);
  }

  get live(): boolean {
    return !this.closed;
  }

  dispose(): void {
    this.closed = true;
    this.screen.terminal.dispose();
    this.wake();
  }
}

/**
 * The shells one program holds (docs/terminals.md, "Where a terminal
 * lives"): each one's pseudoterminal and its kept screen live here, so a
 * window that closes, reloads or loses its link ends nothing, and everything
 * typed or shown stays in this program's memory. The terminals' holder
 * (`./holder/holder.ts`) runs one apart from the service that asks for it.
 */
export class Terminals implements Shells {
  private readonly held = new Map<string, HeldTerminal>();
  /** What each start became, from the moment it was asked. */
  private readonly starts = new Map<string, Promise<TerminalStart>>();
  private readonly ends = new Map<string, TerminalEnd>();
  /** The person's runs whose lines went with their shell, for a window between two reads as it ended. */
  private readonly spent = new Map<string, true>();
  private readonly listening = new Map<string, ((end: TerminalStepResult) => void)[]>();
  private disposed = false;
  private readonly limits: TerminalLimits;
  private readonly system: TerminalSystem;
  /** The name of the shell each of the person's own runs, to tell its prompt by. */
  private readonly shells = new Map<string, string>();

  constructor(limits: Partial<TerminalLimits> = {}, system: Partial<TerminalSystem> = {}) {
    this.limits = { ...LIMITS, ...limits };
    this.system = { spawn: spawnPty, inFront: inFrontOf, ...system };
  }

  /** Starts `run` with `begin`, once however often it is asked. */
  start(run: string, begin: () => Promise<TerminalStart>): Promise<TerminalStart> {
    const asked = this.starts.get(run);
    if (asked) return asked;
    const start = begin();
    keep(this.starts, run, start);
    return start;
  }

  /**
   * Waits out a start under way, which a dropped link can part from its
   * answer: until it is done, no shell held says nothing about the run.
   */
  private started(run: string): Promise<TerminalStart | undefined> {
    return Promise.resolve(this.starts.get(run)).catch(() => undefined);
  }

  async openProgram(
    run: string,
    size: TerminalSize,
    program: PtyProgram,
    person?: HeldPersonTerminal,
  ): Promise<void> {
    const own =
      person && ((process: PtyProcess) => ({ running: () => runningIn(process, person.shell) }));
    await this.open(run, size, (at) => this.system.spawn(program, at), own);
    if (person) this.shells.set(run, person.shell);
  }

  async inFront(run: string): Promise<string | null> {
    const held = this.held.get(run);
    const shell = this.shells.get(run);
    return held && shell !== undefined ? this.system.inFront(held.process, shell) : null;
  }

  /** How many shells run now. */
  live(): number {
    return [...this.held.values()].filter((held) => held.live).length;
  }

  /** Starts a shell with `spawn` and keeps its screen as `run`. */
  async open(
    run: string,
    size: TerminalSize,
    spawn: (size: TerminalSize) => PtyProcess | Promise<PtyProcess>,
    own?: (process: PtyProcess) => OwnShell,
  ): Promise<void> {
    if (this.held.has(run)) throw new Error("That run already has a shell.");
    const screen = await keptScreen(size);
    const process = await spawn(size);
    if (this.disposed) {
      process.kill();
      screen.terminal.dispose();
      throw new Error("The service is going.");
    }
    this.held.set(
      run,
      new HeldTerminal(
        process,
        screen,
        size,
        this.limits,
        (end) => this.end(run, end, own ? 0 : this.limits.endedMs),
        own?.(process),
      ),
    );
  }

  private end(run: string, end: TerminalEnd, keptMs: number): void {
    keep(this.ends, run, end);
    for (const hear of this.listening.get(run) ?? []) hear(end);
    this.listening.delete(run);
    this.shells.delete(run);
    setTimeout(() => {
      if (!keptMs) keep(this.spent, run, true);
      this.held.get(run)?.dispose();
      this.held.delete(run);
    }, keptMs).unref();
  }

  async read(ask: TerminalRead): Promise<TerminalChunk> {
    await this.started(ask.run);
    const held = await this.held.get(ask.run)?.read(ask);
    if (held) return held;
    if (!this.spent.has(ask.run)) return { state: "gone" };
    const { after, cols, rows } = ask;
    return { state: "ended", snapshot: false, from: after, to: after, data: "", cols, rows };
  }

  type(run: string, data: string): { ok: boolean } {
    return { ok: this.held.get(run)?.type(data) ?? false };
  }

  resize(run: string, size: TerminalSize): { ok: boolean } {
    return { ok: this.held.get(run)?.resize(size) ?? false };
  }

  /** Closes `run`'s terminal, as closing a window of one does; its end is heard as any other. */
  kill(run: string, signal?: string): void {
    this.held.get(run)?.kill(signal);
  }

  /** How `run` ended, once it has, or why its start ran nothing; unknown when nothing tells. */
  async ended(run: string): Promise<TerminalStepResult> {
    const start = await this.started(run);
    if (start && start.status !== "started") return start;
    const end = this.ends.get(run);
    if (end || !this.held.has(run)) return end ?? { status: "unknown" };
    return new Promise((hear) => {
      this.listening.set(run, [...(this.listening.get(run) ?? []), hear]);
    });
  }

  /** This program is going: every shell hears its terminal close, as when a window of one closes. */
  dispose(): void {
    this.disposed = true;
    for (const held of this.held.values()) {
      held.kill();
      held.dispose();
    }
    this.held.clear();
    for (const hearing of this.listening.values())
      for (const hear of hearing) hear({ status: "unknown" });
    this.listening.clear();
  }
}

function keep<T>(kept: Map<string, T>, run: string, value: T): void {
  kept.set(run, value);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
}

/** Loaded with the first terminal, so a service that opens none starts no slower. */
const screenParts = () =>
  Promise.all([import("@xterm/headless"), import("@xterm/addon-serialize")]);

/** Loads all a terminal needs now, for a program whose files an update may replace before one opens. */
export async function loadTerminalParts(): Promise<void> {
  await Promise.all([screenParts(), import("node-pty")]);
}

async function keptScreen(size: TerminalSize): Promise<Screen> {
  const [{ default: headless }, { default: addon }] = await screenParts();
  const terminal = new headless.Terminal({
    ...size,
    scrollback: TERMINAL_KEPT_LINES,
    allowProposedApi: true,
  });
  const serialize = new addon.SerializeAddon();
  terminal.loadAddon(serialize as never);
  return { terminal, serialize };
}
