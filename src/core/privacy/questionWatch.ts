import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { PrivacyWait } from "@shared/load";
import {
  ANY_MACOS_QUESTION,
  isMacosQuestion,
  macosQuestionOf,
  type PrivacyWaitState,
} from "@shared/macosQuestions";
import { readProcesses, readReceiptProcess } from "../placed/processResources";
import type { ShellGroups } from "../placed/shellGroups";
import { ANSWER_WAIT_MS, bundleOf, startedHere, taskOfProgram } from "./captureWatch";
import { heldInOpen } from "./heldInOpen";
import {
  type PrivacyAnswer,
  type PrivacyLogLine,
  type PrivacyLogRun,
  readPrivacyLogLine,
  type TaskPlace,
} from "./privacyLog";

/**
 * The questions macOS holds this computer's programs behind
 * (docs/macos-privacy.md, "The question watch"), the same on the home and on
 * every Mac that runs work for it. macOS puts one up when a program the app
 * started, or the app itself, reaches a protected folder, and that program
 * waits until a person at that Mac answers. Nobody else is told, so the watch
 * reads it from macOS's log.
 *
 * A question outlives its program: ending the program leaves the question on
 * the screen, and macOS then holds every later program that reaches the same
 * folder without a line naming the folder. So a question stands until macOS
 * logs its answer. A program held behind one is looked for after the line it
 * does have (`HELD_SERVICE`) and told only once its own stack shows it held.
 */

/** How long an ended wait stays in the readings, so a home that missed a few still reads its end. */
export const PRIVACY_WAIT_KEEP_MS = 10 * 60_000;
/** The most waits one reading carries (`privacyWaitSchema`). */
export const PRIVACY_WAITS_MAX = 50;
/**
 * macOS asks whether a program has Full Disk Access before it asks about the
 * folder, about 5 ms apart. A program with that line and none of its own
 * after this long may be held behind another program's question, or may have
 * been refused silently and gone on, so its stack is read then.
 */
export const HELD_AFTER_MS = 1_000;
const HELD_SERVICE = "kTCCServiceSystemPolicyAllFiles";
/** How often a waiting program is checked for having ended, which macOS logs nowhere. */
export const ENDED_CHECK_MS = 2_000;
/**
 * How long after one look at a program held behind a question the next one
 * comes: macOS logs nowhere that it went on. Each look that finds it held
 * doubles the time up to the longest, since a question can stand for days.
 */
export const STILL_HELD_CHECK_MS = 10_000;
export const STILL_HELD_CHECK_MAX_MS = 2 * 60_000;

const PROGRAM_NAME_MAX = 200;

type Question = ReturnType<typeof macosQuestionOf> & string;

/** A request of the app's or one of its programs, from its attribution line to macOS's answer. */
type Request = {
  pid: number;
  program: string;
  question: Question;
  /** macOS logged that it shows the question; one of an unlisted permission counts only then. */
  prompted: boolean;
  /** Runs until an answer from an earlier choice would have come; such a request is never told. */
  answerWait?: ReturnType<typeof setTimeout>;
  found?: Found;
  wait?: Wait;
};
type Found = { taskId?: string; started?: string };

/** One program macOS holds, told once however many requests it makes for one question. */
type Wait = Found & {
  id: string;
  pid: number;
  program: string;
  question: Question;
  state: PrivacyWaitState;
  /** Its own requests macOS has not answered: the question stands while there is one. */
  requests: Set<string>;
  /** For a program with no request of its own, those that stood when it was held. */
  behind?: Set<string>;
  /** When the last look at the stack of a program of `behind` ended, and how long the next one waits. */
  looked?: { at: number; wait: number };
  at: number;
  endedAt?: number;
  /** It was not running at the last check. */
  gone?: boolean;
};

type Checked = {
  request: string;
  program: string;
  timer?: ReturnType<typeof setTimeout>;
  /** A question was answered since the look at its stack began, so that look may be out of date. */
  answered?: boolean;
};

export type QuestionWatchOptions = {
  /** This app's process: macOS names it as responsible for the programs it starts. */
  self: number;
  /** The app's own bundle, ending in `/`. */
  ownBundle: string | undefined;
  taskOf: (pid: number) => Promise<string | undefined>;
  /** A program's birth stamp, which its number alone does not keep apart from a later program's. */
  startedAt: (pid: number) => Promise<string | undefined>;
  /** Whether a program's stack shows it waiting to open a file; undefined when it cannot be read. */
  held: (pid: number) => Promise<boolean | undefined>;
  running?: (pid: number) => boolean;
  end?: (pid: number) => void;
  /** Hears that a wait began or ended, which nobody may be asking for. */
  changed?: () => void;
  now?: () => number;
};

export class QuestionWatch {
  private readonly contexts = new Map<string, { service: string; preflight: boolean }>();
  private readonly requests = new Map<string, Request>();
  /** Programs with a Full Disk Access check and no line since, by process, until the look at their stack ends. */
  private readonly checked = new Map<number, Checked>();
  /** Programs whose stack is being read: on a busy Mac a read outlasts the time to the next one. */
  private readonly looking = new Set<number>();
  private waits: Wait[] = [];
  private ends: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: QuestionWatchOptions) {}

  /** What the computer's load reading carries: what macOS holds now, then what ended lately. */
  reading(): PrivacyWait[] {
    const now = this.now();
    this.waits = this.waits.filter(
      (wait) => open(wait) || now - (wait.endedAt ?? wait.at) <= PRIVACY_WAIT_KEEP_MS,
    );
    return [...this.waits.filter(open), ...this.waits.filter((wait) => !open(wait)).reverse()]
      .slice(0, PRIVACY_WAITS_MAX)
      .map(({ id, taskId, question, program, state, requests, at }) => ({
        id,
        ...(taskId ? { taskId } : {}),
        question,
        program,
        state,
        ...(requests.size > 0 ? { standing: true as const } : {}),
        agoMs: Math.max(0, now - at),
      }));
  }

  /**
   * Ends the program macOS holds, never a later one with its number and never
   * once it has its answer. It grants nothing, and leaves the question itself
   * on that Mac's screen.
   */
  async stopCommand(taskId: string, id: string): Promise<boolean> {
    const wait = this.waits.find((each) => each.id === id);
    if (!wait || wait.taskId !== taskId || !wait.started) return false;
    const { pid, started } = wait;
    const [owner, now] = await Promise.all([
      this.options.taskOf(pid).catch(() => undefined),
      this.options.startedAt(pid).catch(() => undefined),
    ]);
    if (owner !== taskId || now !== started || wait.state !== "waiting") return false;
    try {
      (this.options.end ?? kill)(pid);
    } catch {
      return false;
    }
    this.endedProgram(pid);
    return true;
  }

  heard(text: string): void {
    const line = readPrivacyLogLine(text);
    if (line) this.read(line);
  }

  /**
   * The log reader ended: no answer to an open question will be heard, so
   * nothing waits as far as this computer can tell.
   */
  unheard(): void {
    this.forget();
    const standing = this.waits.filter(open);
    for (const wait of standing) {
      wait.requests.clear();
      this.close(wait, "unheard");
    }
    if (standing.length > 0) this.told();
  }

  stop(): void {
    this.forget();
    clearInterval(this.ends);
    this.ends = undefined;
  }

  private forget(): void {
    for (const { timer } of this.checked.values()) clearTimeout(timer);
    for (const { answerWait } of this.requests.values()) clearTimeout(answerWait);
    this.checked.clear();
    this.contexts.clear();
    this.requests.clear();
  }

  private read(line: PrivacyLogLine): void {
    switch (line.kind) {
      case "context":
        // A question that waited its turn logs its context again under the same id.
        if (!this.requests.has(line.request)) this.contexts.set(line.request, line);
        return;
      case "attribution":
        this.asked(line);
        return;
      case "prompting": {
        const request = this.requests.get(line.request);
        if (!request || request.prompted) return;
        request.prompted = true;
        if (request.found) this.wait(line.request, request);
        else this.look(line.request, request);
        return;
      }
      case "result":
        this.answered(line.request, line.answer);
    }
  }

  private asked(line: Extract<PrivacyLogLine, { kind: "attribution" }>): void {
    const context = this.contexts.get(line.request);
    this.contexts.delete(line.request);
    if (!context || !this.ours(line)) return;
    const { accessing: pid } = line;
    const program = basename(line.program ?? "").slice(0, PROGRAM_NAME_MAX);
    if (context.service === HELD_SERVICE) {
      if (context.preflight) this.check(line.request, pid, program);
      return;
    }
    // Any other state check says nothing about a folder: `find` makes one for the media library while held.
    if (context.preflight && !context.service.startsWith("kTCCServiceSystemPolicy")) return;
    this.uncheck(pid);
    const question = context.preflight ? undefined : macosQuestionOf(context.service);
    if (!question) {
      this.letGo(pid, "other");
      return;
    }
    const request: Request = { pid, program, question, prompted: false };
    this.requests.set(line.request, request);
    request.answerWait = setTimeout(() => this.look(line.request, request), ANSWER_WAIT_MS);
    request.answerWait.unref();
  }

  /** Finds the program of a request macOS did not answer at once, then tells of it. */
  private look(id: string, request: Request): void {
    clearTimeout(request.answerWait);
    void this.find(request.pid).then((found) => {
      if (this.requests.get(id) !== request) return;
      request.found = found;
      this.wait(id, request);
    });
  }

  /** Whether the app started the program, or is the program: macOS then names nobody as responsible. */
  private ours(line: Extract<PrivacyLogLine, { kind: "attribution" }>): boolean {
    const { self } = this.options;
    if (line.accessing === self) return line.responsible === undefined || line.responsible === self;
    return startedHere(line, this.options);
  }

  private async find(pid: number): Promise<Found> {
    // Without a task or a birth stamp, no stop reaches Infinitary itself.
    if (pid === this.options.self) return {};
    const [taskId, started] = await Promise.all([
      this.options.taskOf(pid).catch(() => undefined),
      this.options.startedAt(pid).catch(() => undefined),
    ]);
    return { ...(taskId ? { taskId } : {}), ...(started ? { started } : {}) };
  }

  /** Tells of a request macOS has not answered, once its program was looked for and macOS is known to ask. */
  private wait(id: string, request: Request): void {
    if (!request.found || request.wait) return;
    if (!isMacosQuestion(request.question) && !request.prompted) return;
    const { pid, question } = request;
    const held = this.waits.find(
      (wait) =>
        wait.state === "waiting" && wait.pid === pid && (wait.behind || wait.question === question),
    );
    if (held) {
      held.question = question;
      delete held.behind;
      held.requests.add(id);
      request.wait = held;
      this.told();
      return;
    }
    request.wait = this.begin(request, request.found, new Set([id]));
    this.told();
  }

  private begin(
    { pid, program, question }: Pick<Request, "pid" | "program" | "question">,
    found: Found,
    requests: Set<string>,
  ): Wait {
    const wait: Wait = {
      id: randomUUID(),
      pid,
      program,
      question,
      ...found,
      state: "waiting",
      requests,
      at: this.now(),
    };
    this.waits.push(wait);
    if (!this.running(pid)) this.close(wait, "stopped");
    this.ends ??= setInterval(() => this.checkEnded(), ENDED_CHECK_MS).unref();
    return wait;
  }

  private answered(id: string, answer: PrivacyAnswer): void {
    this.contexts.delete(id);
    // A program with Full Disk Access is held behind nothing.
    if (answer === "allowed")
      for (const [pid, { request }] of this.checked) if (request === id) this.uncheck(pid);
    const request = this.requests.get(id);
    if (!request) return;
    clearTimeout(request.answerWait);
    this.requests.delete(id);
    const { wait } = request;
    if (!wait) {
      this.letGo(request.pid, answer);
      return;
    }
    for (const checked of this.checked.values()) checked.answered = true;
    wait.requests.delete(id);
    if (wait.requests.size === 0) this.close(wait, answer);
    for (const each of this.waits) {
      if (!each.behind?.has(id)) continue;
      each.behind.delete(id);
      delete each.looked;
      if (each.behind.size === 0)
        this.close(each, isMacosQuestion(each.question) ? answer : "other");
    }
    this.told();
  }

  private check(request: string, pid: number, program: string): void {
    this.uncheck(pid);
    const checked: Checked = { request, program };
    this.checked.set(pid, checked);
    this.lookLater(pid, checked);
  }

  private lookLater(pid: number, checked: Checked): void {
    checked.timer = setTimeout(() => void this.held(pid, checked), HELD_AFTER_MS);
    checked.timer.unref();
  }

  private uncheck(pid: number): void {
    clearTimeout(this.checked.get(pid)?.timer);
    this.checked.delete(pid);
  }

  /**
   * A program that asked about Full Disk Access and then logged nothing, told
   * once its stack shows it held. Which question holds it is known only when
   * one alone stands; after a restart of the app, whose earlier lines are
   * gone, none is known and it is told of all the same. A line of its own or
   * the log reader's end while its stack is read takes it off `checked`, and
   * nothing is told; an answer to a question meanwhile has it looked at again.
   */
  private async held(pid: number, checked: Checked): Promise<void> {
    if (this.looking.has(pid)) {
      this.lookLater(pid, checked);
      return;
    }
    checked.answered = false;
    const mayWait = pid !== this.options.self && this.running(pid) && !this.waitsNow(pid);
    const held = mayWait && (await this.stack(pid));
    const found = held ? await this.find(pid) : {};
    if (this.checked.get(pid) !== checked) return;
    if (held && checked.answered) {
      this.lookLater(pid, checked);
      return;
    }
    this.checked.delete(pid);
    if (!held || !this.running(pid) || this.waitsNow(pid)) return;
    const standing = [...this.requests].filter(([, { wait }]) => wait);
    const questions = new Set(standing.map(([, { question }]) => question));
    const [only] = questions;
    const wait = this.begin(
      {
        pid,
        program: checked.program,
        question: questions.size === 1 && only ? only : ANY_MACOS_QUESTION,
      },
      found,
      new Set(),
    );
    wait.behind = new Set(standing.map(([id]) => id));
    wait.looked = { at: this.now(), wait: STILL_HELD_CHECK_MS };
    this.told();
  }

  /** One read of a program's stack at a time; undefined when it cannot be read. */
  private async stack(pid: number): Promise<boolean | undefined> {
    this.looking.add(pid);
    try {
      return await this.options.held(pid);
    } catch {
      return undefined;
    } finally {
      this.looking.delete(pid);
    }
  }

  /** Looks again at a program held behind a question, and closes its wait once it goes on. */
  private async lookAgain(wait: Wait): Promise<void> {
    const held = await this.stack(wait.pid);
    // An answer that came meanwhile left no last look: the next one comes soon again.
    const next = wait.looked
      ? Math.min(wait.looked.wait * 2, STILL_HELD_CHECK_MAX_MS)
      : STILL_HELD_CHECK_MS;
    wait.looked = { at: this.now(), wait: next };
    if (held !== false || !wait.behind || wait.state !== "waiting") return;
    this.close(wait, "other");
    this.told();
  }

  /** A line of the program's own shows that it is held behind another's question no longer. */
  private letGo(pid: number, state: PrivacyWaitState): void {
    const behind = this.waits.filter(
      (wait) => wait.behind && wait.pid === pid && wait.state === "waiting",
    );
    for (const wait of behind) this.close(wait, state);
    if (behind.length > 0) this.told();
  }

  /**
   * An answer frees its program, which may have ended before the line with the
   * answer is read, so a program counts as ended once it was gone twice.
   */
  private checkEnded(): void {
    const waiting = this.waits.filter((wait) => wait.state === "waiting");
    for (const wait of waiting) {
      if (this.running(wait.pid)) {
        const due = !wait.looked || this.now() - wait.looked.at >= wait.looked.wait;
        if (wait.behind && due && !this.looking.has(wait.pid)) void this.lookAgain(wait);
        continue;
      }
      if (wait.gone) this.endedProgram(wait.pid);
      wait.gone = true;
    }
    if (waiting.length > 0) return;
    clearInterval(this.ends);
    this.ends = undefined;
  }

  private endedProgram(pid: number): void {
    const ended = this.waits.filter((wait) => wait.pid === pid && wait.state === "waiting");
    for (const wait of ended) this.close(wait, "stopped");
    if (ended.length > 0) this.told();
  }

  /** A wait ends once: a later answer only takes its question off the screen. */
  private close(wait: Wait, state: PrivacyWaitState): void {
    if (wait.state !== "waiting") return;
    wait.state = state;
    wait.endedAt = this.now();
  }

  private waitsNow(pid: number): boolean {
    return this.waits.some((wait) => wait.pid === pid && wait.state === "waiting");
  }

  private running(pid: number): boolean {
    return (this.options.running ?? isRunning)(pid);
  }

  private told(): void {
    this.options.changed?.();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

function open(wait: Wait): boolean {
  return wait.state === "waiting" || wait.requests.size > 0;
}

function kill(pid: number): void {
  process.kill(pid, "SIGKILL");
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export type RunningQuestionWatch = Pick<QuestionWatch, "reading" | "stopCommand" | "stop">;

/** The question watch of one computer, over the log every watch there hears. */
export function startQuestionWatch(options: {
  log: PrivacyLogRun;
  shellGroups: Pick<ShellGroups, "of">;
  places: () => readonly TaskPlace[];
  changed?: () => void;
  execPath?: string;
}): RunningQuestionWatch {
  const watch = new QuestionWatch({
    self: process.pid,
    ownBundle: bundleOf(options.execPath ?? process.execPath),
    taskOf: async (pid) => taskOfProgram(pid, (await readProcesses()) ?? [], options),
    startedAt: async (pid) => {
      const process = await readReceiptProcess(pid);
      return process && !process.exited ? process.started : undefined;
    },
    held: heldInOpen,
    ...(options.changed ? { changed: options.changed } : {}),
  });
  const running = options.log({ line: (text) => watch.heard(text), ended: () => watch.unheard() });
  return {
    reading: () => watch.reading(),
    stopCommand: (taskId, id) => watch.stopCommand(taskId, id),
    stop: () => {
      running.stop();
      watch.stop();
    },
  };
}
