import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { errorText } from "../personal/errorText";
import { type SessionCopier, sessionCopyThread } from "../storage/sessionCopyThread";
import { helpersFolder } from "../storage/sessionHelpers";

export type HeldHelpersOptions = {
  /** Each task whose record is here. */
  tasks: () => readonly string[];
  /** Where a task's sessions stand. */
  sessionsOf: (task: string) => string;
  /** The Claude Code folders this computer's accounts run in. */
  claudeDirs: () => readonly string[];
  /** Whether a pass over every task finished here before. */
  done: () => boolean | Promise<boolean>;
  /** Notes that one did. */
  finished: () => void | Promise<void>;
  /** Runs the work on a task's record beside nothing else that writes it; at once when absent. */
  inTurn?: (task: string, work: () => Promise<void>) => Promise<void>;
  /** Helpers' files came into the task's record. */
  copied?: (task: string) => void;
  log: (line: string) => void;
  copier?: Pick<SessionCopier, "helpers">;
};

/** The client's transcripts by their file name, and whether every folder they stand in could be read. */
type Held = { transcripts: ReadonlyMap<string, readonly string[]>; whole: boolean };

/**
 * Once on each computer after the update, in the background: the helpers'
 * conversations Claude Code still holds for the tasks whose record is here
 * are copied into it (#2867), which earlier versions never did. Only a
 * session whose transcript the client still holds counts, since the pass
 * that removes words from outside finds a session's files by it
 * (`ClaudeFiles`). What cannot be read holds back nothing else: the pass
 * goes on past it and runs again at the next start, as one cut short does,
 * and a copy already whole costs it no read.
 */
export class HeldHelpers {
  private held: Promise<Held> | undefined;
  private readonly kept = new Map<string, Promise<boolean>>();
  private passing = false;
  private stopped = false;

  constructor(private readonly options: HeldHelpersOptions) {}

  /** The pass over every task, one after another; nothing once one finished. */
  async run(): Promise<void> {
    if (await this.options.done()) return;
    let whole = true;
    this.passing = true;
    for (const id of this.options.tasks()) {
      if (this.stopped) return;
      if (!(await this.keep(id))) whole = false;
    }
    this.passing = false;
    this.held = undefined;
    this.kept.clear();
    if (whole && !this.stopped) await this.options.finished();
  }

  stop(): void {
    this.stopped = true;
  }

  /**
   * One task's helpers, now: at most once while the pass runs, and never
   * after one finished. Answers false, never rejecting, when some of what
   * the client holds could not be read or copied; the rest came in.
   */
  async keep(task: string): Promise<boolean> {
    if (await this.options.done()) return true;
    const known = this.kept.get(task);
    if (known) return known;
    const keeping = this.keepTask(task).catch((caught: unknown) => {
      // i18n-exempt: a line in the app's own log, read in English like its others
      this.options.log(`could not keep the helpers of ${task}: ${errorText(caught)}`);
      return false;
    });
    this.kept.set(task, keeping);
    const whole = await keeping;
    // What failed is tried again at the next ask.
    if (!whole) this.kept.delete(task);
    return whole;
  }

  private async keepTask(task: string): Promise<boolean> {
    const sessions = this.options.sessionsOf(task);
    this.held ??= this.transcriptsHeld();
    const held = await this.held;
    // A folder that could not be read is looked at again once the pass is over.
    if (!held.whole && !this.passing) this.held = undefined;
    const found = (await entriesOf(sessions)).flatMap(({ name }) =>
      name.endsWith(".jsonl")
        ? (held.transcripts.get(name) ?? []).map((transcript) => ({
            transcript,
            main: join(sessions, name),
          }))
        : [],
    );
    if (found.length === 0) return held.whole;
    const copy = async () => {
      let copied = 0;
      const failures: string[] = [];
      for (const { transcript, main } of found) {
        const outcome = await (this.options.copier ?? sessionCopyThread())
          .helpers(helpersFolder(transcript), helpersFolder(main), main)
          .catch((caught: unknown) => ({ copied: 0, failed: 1, error: errorText(caught) }));
        copied += outcome.copied;
        if (outcome.failed > 0) failures.push(outcome.error ?? "");
      }
      if (copied > 0) this.options.copied?.(task);
      if (failures.length > 0) throw new Error(failures[0]);
    };
    await (this.options.inTurn ?? ((_task, work) => work()))(task, copy);
    return held.whole;
  }

  /** The transcripts with a folder beside them in the Claude Code folders. */
  private async transcriptsHeld(): Promise<Held> {
    const transcripts = new Map<string, string[]>();
    let whole = true;
    const entriesIn = (dir: string) =>
      entriesOf(dir).catch((caught: unknown) => {
        whole = false;
        // i18n-exempt: a line in the app's own log, read in English like its others
        this.options.log(`could not look for helpers in ${dir}: ${errorText(caught)}`);
        return [];
      });
    for (const claudeDir of this.options.claudeDirs()) {
      const projects = join(claudeDir, "projects");
      for (const project of await entriesIn(projects)) {
        if (!project.isDirectory()) continue;
        const dir = join(projects, project.name);
        const entries = await entriesIn(dir);
        const folders = new Set(
          entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
        );
        for (const { name } of entries) {
          if (!name.endsWith(".jsonl") || !folders.has(name.slice(0, -".jsonl".length))) continue;
          transcripts.set(name, [...(transcripts.get(name) ?? []), join(dir, name)]);
        }
      }
    }
    return { transcripts, whole };
  }
}

async function entriesOf(dir: string): Promise<Dirent[]> {
  return readdir(dir, { withFileTypes: true }).catch((caught: NodeJS.ErrnoException) => {
    if (caught.code === "ENOENT" || caught.code === "ENOTDIR") return [];
    throw caught;
  });
}
