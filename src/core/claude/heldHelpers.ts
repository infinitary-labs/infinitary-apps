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

/**
 * Once on each computer after the update, in the background: the helpers'
 * conversations Claude Code still holds for the tasks whose record is here
 * are copied into it (#2867), which earlier versions never did. Only a
 * session whose transcript the client still holds counts, since the pass
 * that removes words from outside finds a session's files by it
 * (`ClaudeFiles`). A pass cut short runs again at the next start, and a copy
 * already whole costs it no read.
 */
export class HeldHelpers {
  private held: Promise<ReadonlyMap<string, readonly string[]>> | undefined;
  private readonly kept = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(private readonly options: HeldHelpersOptions) {}

  /** The pass over every task, one after another; nothing once one finished. */
  async run(): Promise<void> {
    if (await this.options.done()) return;
    let failed = false;
    for (const id of this.options.tasks()) {
      if (this.stopped) return;
      await this.keep(id).catch((caught: unknown) => {
        failed = true;
        // i18n-exempt: a line in the app's own log, read in English like its others
        this.options.log(`could not keep the helpers of ${id}: ${errorText(caught)}`);
      });
    }
    this.held = undefined;
    this.kept.clear();
    if (!failed && !this.stopped) await this.options.finished();
  }

  stop(): void {
    this.stopped = true;
  }

  /** One task's helpers, now: at most once while the pass runs, and never after one finished. */
  async keep(task: string): Promise<void> {
    if (await this.options.done()) return;
    const known = this.kept.get(task);
    if (known) return known;
    const keeping = this.keepTask(task);
    this.kept.set(task, keeping);
    // A failure is tried again at the next ask.
    keeping.catch(() => this.kept.delete(task));
    return keeping;
  }

  private async keepTask(task: string): Promise<void> {
    const sessions = this.options.sessionsOf(task);
    this.held ??= transcriptsHeld(this.options.claudeDirs());
    const held = await this.held;
    const found = (await entriesOf(sessions)).flatMap(({ name }) =>
      name.endsWith(".jsonl")
        ? (held.get(name) ?? []).map((transcript) => ({ transcript, main: join(sessions, name) }))
        : [],
    );
    if (found.length === 0) return;
    const copy = async () => {
      let copied = 0;
      for (const { transcript, main } of found) {
        const outcome = await (this.options.copier ?? sessionCopyThread()).helpers(
          helpersFolder(transcript),
          helpersFolder(main),
          main,
        );
        copied += outcome.copied;
        if (outcome.failed > 0) throw new Error(outcome.error);
      }
      if (copied > 0) this.options.copied?.(task);
    };
    await (this.options.inTurn ?? ((_task, work) => work()))(task, copy);
  }
}

/** The transcripts with a folder beside them in these Claude Code folders, by their file name. */
async function transcriptsHeld(
  claudeDirs: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const held = new Map<string, string[]>();
  for (const claudeDir of claudeDirs) {
    const projects = join(claudeDir, "projects");
    for (const project of await entriesOf(projects)) {
      if (!project.isDirectory()) continue;
      const dir = join(projects, project.name);
      const entries = await entriesOf(dir);
      const folders = new Set(
        entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      );
      for (const { name } of entries) {
        if (!name.endsWith(".jsonl") || !folders.has(name.slice(0, -".jsonl".length))) continue;
        held.set(name, [...(held.get(name) ?? []), join(dir, name)]);
      }
    }
  }
  return held;
}

async function entriesOf(dir: string): Promise<Dirent[]> {
  return readdir(dir, { withFileTypes: true }).catch((caught: NodeJS.ErrnoException) => {
    if (caught.code === "ENOENT" || caught.code === "ENOTDIR") return [];
    throw caught;
  });
}
