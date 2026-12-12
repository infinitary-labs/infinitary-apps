import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync } from "node:fs";
import { Socket } from "node:net";
import { constants as system } from "node:os";
import type { Readable } from "node:stream";
import { isExecutable } from "./userBin";

/**
 * The start of git and GitHub CLI, the programs the app starts most
 * (`gitProcess.ts`). Node starts a program with a fork, which on Linux holds
 * the main thread while the kernel copies the page tables of all the memory
 * the app holds outside V8. Once `startWithoutCopying` settled there, these
 * start through glibc's posix_spawn, which shares that memory until the
 * program runs (docs/architecture.md, "Starting git on Linux", with the two
 * runs of git that stay with Node). Node keeps every start that meets a
 * refusal, so each failure is told in its words.
 */

/** What a caller has of a started program; Node's own child has it too. */
export interface StartedProgram {
  readonly pid?: number;
  /**
   * Both are to be read or destroyed, or "close" never comes. Node gives
   * neither where the app has no descriptor left for them: "error" follows.
   */
  readonly stdout?: Readable;
  readonly stderr?: Readable;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: Closed): unknown;
}

type Closed = (code: number | null, signal: NodeJS.Signals | null) => void;

type StartProgram = (
  file: string,
  args: readonly string[],
  options: {
    env: NodeJS.ProcessEnv;
    /** Whether it leads a session and a process group of its own. */
    detached: boolean;
  },
) => StartedProgram;

/** Starts without a copy, or not at all where anything is refused. */
let uncopied: ((...start: Parameters<StartProgram>) => StartedProgram | undefined) | undefined;

export const startProgram: StartProgram = (file, args, options) =>
  uncopied?.(file, args, options) ?? spawn(file, args, { ...options, windowsHide: true });

/** glibc's values on Linux, the same on x64 and arm64, which Node's constants leave out. */
const AF_UNIX = 1;
const SOCK_STREAM = 1;
const SOCK_CLOEXEC = 0o2000000;
const WNOHANG = 1;
const POSIX_SPAWN_SETSIGDEF = 0x04;
const POSIX_SPAWN_SETSIGMASK = 0x08;
const POSIX_SPAWN_SETSID = 0x80;

/** Room for each of glibc's opaque structs; the largest, posix_spawnattr_t, is 336 bytes. */
const STRUCT_BYTES = 512;

// i18n-exempt: a C declaration koffi reads
const POSIX_SPAWN =
  "int posix_spawn(_Out_ int *pid, const char *path, void *actions, void *attributes, const char **argv, const char **envp)";

async function openLibc() {
  // An import at the top would refuse this module, and with it every start of
  // git, where koffi's native library does not load.
  const { default: koffi } = await import("koffi");
  const library = koffi.load("libc.so.6");
  // i18n-exempt: C declarations koffi reads
  return {
    spawn: library.func(POSIX_SPAWN),
    initActions: library.func("int posix_spawn_file_actions_init(void *actions)"),
    destroyActions: library.func("int posix_spawn_file_actions_destroy(void *actions)"),
    addDup2: library.func("int posix_spawn_file_actions_adddup2(void *actions, int fd, int to)"),
    initAttributes: library.func("int posix_spawnattr_init(void *attributes)"),
    setFlags: library.func("int posix_spawnattr_setflags(void *attributes, short flags)"),
    setDefaultSignals: library.func(
      "int posix_spawnattr_setsigdefault(void *attributes, void *signals)",
    ),
    setSignalMask: library.func("int posix_spawnattr_setsigmask(void *attributes, void *signals)"),
    fillSignals: library.func("int sigfillset(void *signals)"),
    emptySignals: library.func("int sigemptyset(void *signals)"),
    socketPair: library.func("int socketpair(int domain, int type, int protocol, void *fds)"),
    waitFor: library.func("int waitpid(int pid, void *status, int options)"),
  };
}

type Libc = Awaited<ReturnType<typeof openLibc>>;

/** The signals a program starts with, and whether it leads a session of its own. */
function attributesOf(c: Libc, ownSession: boolean): Buffer {
  const attributes = Buffer.alloc(STRUCT_BYTES);
  const [every, none] = [Buffer.alloc(STRUCT_BYTES), Buffer.alloc(STRUCT_BYTES)];
  c.fillSignals(every);
  c.emptySignals(none);
  const session = ownSession ? POSIX_SPAWN_SETSID : 0;
  const refused =
    c.initAttributes(attributes) ||
    // Handled signals reset by themselves; the ones this process ignores, as
    // Node ignores a broken pipe, would stay ignored in the program.
    c.setDefaultSignals(attributes, every) ||
    c.setSignalMask(attributes, none) ||
    c.setFlags(attributes, POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK | session);
  if (refused) throw new Error(`posix_spawnattr refused: ${refused}`);
  return attributes;
}

/**
 * The program as the C library searches for it: an empty entry is the working
 * directory, and `..` after a link leads where the link does.
 */
const searched = (file: string, path?: string): string | undefined =>
  path
    ?.split(":")
    .map((folder) => `${folder || "."}/${file}`)
    .find(isExecutable);

class UncopiedProgram extends EventEmitter implements StartedProgram {
  readonly stdout: Socket;
  readonly stderr: Socket;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** What "close" waits for: the exit and the end of both streams. */
  private open = 3;

  constructor(
    readonly pid: number,
    private readonly stdin: number,
    stdout: number,
    stderr: number,
  ) {
    super();
    const read = (fd: number) =>
      new Socket({ fd, readable: true, writable: false }).on("close", () => this.closeOne());
    this.stdout = read(stdout);
    this.stderr = read(stderr);
  }

  kill(signal: NodeJS.Signals): boolean {
    // Once its exit is read, the system may give the number to another program.
    if (this.exitCode !== null || this.signalCode !== null) return false;
    try {
      return process.kill(this.pid, signal);
    } catch (error) {
      this.emit("error", error);
      return false;
    }
  }

  /** Takes the exit as waitpid tells it. */
  end(status: number): void {
    const number = status & 0x7f;
    const named = Object.entries(system.signals).find(([, known]) => known === number);
    if (number) this.signalCode = (named?.[0] ?? `SIG${number}`) as NodeJS.Signals;
    else this.exitCode = (status >> 8) & 0xff;
    closeSync(this.stdin);
    this.closeOne();
  }

  private closeOne(): void {
    this.open -= 1;
    if (this.open === 0) this.emit("close", this.exitCode, this.signalCode);
  }
}

/**
 * From when this settles, the main thread of a Linux app starts git and
 * GitHub CLI without copying itself, wherever it asks `startProgram`. Node
 * keeps them where koffi does not load or this system's C library lacks one of
 * the calls. No other thread may ask: only the main one hears the signal that
 * tells of an exit.
 */
export async function startWithoutCopying(): Promise<void> {
  let c: Libc;
  let attributes: { own: Buffer; shared: Buffer };
  try {
    c = await openLibc();
    attributes = { own: attributesOf(c, true), shared: attributesOf(c, false) };
  } catch {
    return;
  }

  const running = new Set<UncopiedProgram>();
  // The system merges the signals of programs that end together, so each is
  // asked, and only by its own number: a wait for any child would take the
  // exits of the ones Node and Chromium start.
  process.on("SIGCHLD", () => {
    const status = new Int32Array(1);
    for (const program of running) {
      if (c.waitFor(program.pid, status, WNOHANG) !== program.pid) continue;
      running.delete(program);
      program.end(status[0] ?? 0);
    }
  });

  uncopied = (file, args, { env, detached }) => {
    const path = file.includes("/") ? file : searched(file, env.PATH);
    const argv = [file, ...args];
    const given = Object.entries(env).flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}=${value}`],
    );
    // C would cut these short, where Node refuses them.
    if (!path || [...argv, ...given].some((text) => text.includes("\0"))) return undefined;

    const actions = Buffer.alloc(STRUCT_BYTES);
    const ours: number[] = [];
    const theirs: number[] = [];
    let refused = c.initActions(actions) !== 0;
    for (let place = 0; place < 3 && !refused; place += 1) {
      const pair = new Int32Array(2);
      refused = c.socketPair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) !== 0;
      if (refused) break;
      const [here = 0, there = 0] = pair;
      ours.push(here);
      theirs.push(there);
      // An end that stands in a standard stream's place would be overwritten.
      refused = there < 3 || c.addDup2(actions, there, place) !== 0;
    }
    const pid: [number] = [0];
    const set = detached ? attributes.own : attributes.shared;
    refused ||= c.spawn(pid, path, actions, set, [...argv, null], [...given, null]) !== 0;
    c.destroyActions(actions);
    for (const fd of theirs) closeSync(fd);
    const [stdin, stdout, stderr] = ours;
    if (refused || stdin === undefined || stdout === undefined || stderr === undefined) {
      for (const fd of ours) closeSync(fd);
      return undefined;
    }
    const program = new UncopiedProgram(pid[0], stdin, stdout, stderr);
    running.add(program);
    return program;
  };
}
