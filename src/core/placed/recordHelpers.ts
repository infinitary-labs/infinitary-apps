import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { speaksRecordRefresh } from "@shared/contractFeatures";
import { SESSION_COPY_FROM_MAX, type WorkOrderResponse } from "@shared/work";
import { contractChange, listsChange } from "../connection/contractChanges";
import { moveInside, writeInside } from "../files/noFollow";
import { errorText } from "../personal/errorText";
import { lstat, pathExists } from "../plainFs";
import { helperFile, helperNames } from "../storage/sessionHelpers";
import type { RecordCopyOptions } from "./recordCopy";

/** Computers whose copy brings a session's helpers in orders of their own (`record-copy-helpers.md`). */
export const RECORD_COPY_HELPERS = contractChange("record-copy-helpers");

type Piece = WorkOrderResponse<"inf:session:copy">["files"][number];

/** A file copied whole beside its place: where the copy ends, whether that computer holds it, and whether it is in place. */
type WholeCopy = { end: number; seen: boolean; done: boolean };

/**
 * The helpers' files of this Mac's copy of a record (`sessionHelpers.ts`),
 * brought home after the rest of it in orders of their own (#2867,
 * docs/helper.md, "The record's copy"): a session can start more helpers
 * than one order names files, and hundreds of them on their way must hold up
 * neither a turn's end nor the conversation's own copy. Each order asks for
 * one range of names, of which this Mac names every file it holds, so a
 * conversation goes on from where its copy ends and only ever grows. A file
 * is written only while the session's own copy is here, so a record purged
 * meanwhile is not made again.
 */
export class RecordHelpers {
  /** One run at a time. */
  private running: Promise<unknown> = Promise.resolve();
  /** The run asked and not started, which every later ask joins. */
  private waiting: Promise<void> | undefined;

  constructor(
    private readonly options: RecordCopyOptions,
    private readonly dir: () => string,
  ) {}

  /** That computer leaves the helpers out of its ordinary copy and answers orders for them. */
  apart(): boolean {
    const { devices, deviceId } = this.options;
    return listsChange(devices.version(deviceId)?.changes, RECORD_COPY_HELPERS);
  }

  /**
   * Brings the helpers' files up to that computer's. With `held`, it first
   * copies what Claude Code there still holds of them into its record, and
   * rejects once the rest is here when that computer could not copy it all.
   */
  bring({ held = false }: { held?: boolean } = {}): Promise<void> {
    if (this.waiting && !held) return this.waiting;
    const dir = this.dir();
    const run = this.running.then(async () => {
      if (this.waiting === run) this.waiting = undefined;
      if (await this.copy(dir, new Map(), held))
        // i18n-exempt: a line in the app's own log, read in English like its others
        throw new Error("that computer could not read all that Claude Code holds of them");
    });
    if (!held) this.waiting = run;
    this.running = run.catch((caught: unknown) =>
      // i18n-exempt: a line in the app's own log, read in English like its others
      this.options.log(
        `could not copy the helpers of ${this.options.task} home: ${errorText(caught)}`,
      ),
    );
    return run;
  }

  /** Resolves, never rejecting, once every run asked before is done. */
  async settled(): Promise<void> {
    await this.running;
  }

  /**
   * These conversations copied whole, after that computer wrote them again
   * shorter: each is put in its place once it is here whole. Answers those
   * that computer does not hold, and those a drop cut short.
   */
  replace(names: readonly string[]): Promise<{ absent: string[]; short: string[] }> {
    const dir = this.dir();
    const whole = new Map<string, WholeCopy>(
      names.map((name) => [name, { end: 0, seen: false, done: false }]),
    );
    const run = this.running.then(async () => {
      await this.copy(dir, whole, false);
      return {
        absent: names.filter((name) => !whole.get(name)?.seen),
        short: names.filter((name) => whole.get(name)?.seen && !whole.get(name)?.done),
      };
    });
    this.running = run.catch((caught: unknown) =>
      // i18n-exempt: a line in the app's own log, read in English like its others
      this.options.log(
        `could not copy the helpers of ${this.options.task} home whole: ${errorText(caught)}`,
      ),
    );
    return run;
  }

  /** Answers whether that computer could not copy all Claude Code holds there, asked with `held`. */
  private async copy(
    dir: string,
    whole: ReadonlyMap<string, WholeCopy>,
    held: boolean,
  ): Promise<boolean> {
    const { task, deviceId, devices } = this.options;
    const staging = `${dir}.helpers`;
    let refresh = speaksRecordRefresh(devices.version(deviceId)?.contract ?? "");
    let first = held;
    let heldShort = false;
    // What this Mac would not write, named as held so it is sent once: at the size and digest sent.
    const refused = new Map<string, { offset: number; digest: string }>();
    let after: string | undefined;
    if (whole.size > 0) await rm(staging, { recursive: true, force: true });
    try {
      for (;;) {
        let through: string | undefined;
        const answer = await devices.askCopy(deviceId, async () => {
          const names = [
            ...new Set([
              ...(await helperNames(dir)),
              ...refused.keys(),
              ...[...whole].filter(([, again]) => !again.done).map(([name]) => name),
            ]),
          ]
            .filter((name) => after === undefined || name > after)
            .sort();
          const named = names.slice(0, SESSION_COPY_FROM_MAX);
          through = named.length < names.length ? named.at(-1) : undefined;
          const from = await Promise.all(
            named.map(async (name) => {
              const no = refused.get(name);
              if (no) return { name, ...no };
              const again = whole.get(name);
              if (again && !again.done) return { name, offset: again.end };
              return { name, ...(await heldOf(dir, name)) };
            }),
          );
          return [
            {
              task,
              from,
              ...(refresh ? { refresh: true } : {}),
              helpers: {
                ...(after === undefined ? {} : { after }),
                ...(through === undefined ? {} : { through }),
                ...(first ? { held: true as const } : {}),
              },
            },
          ];
        });
        refresh = false;
        first = false;
        heldShort ||= answer.heldShort === true;
        let news = false;
        for (const file of answer.files) {
          const again = whole.get(file.name);
          const taken =
            helperFile(file.name) !== undefined &&
            (again && !again.done
              ? await this.replacePiece(dir, staging, file, again)
              : await this.write(dir, file));
          if (taken) refused.delete(file.name);
          news ||= taken || !refused.has(file.name);
          if (!taken)
            refused.set(file.name, {
              offset: file.size,
              digest: digestOf(Buffer.from(file.data, "base64")),
            });
        }
        // An order that brought only what was refused before would be answered the same again.
        if (answer.more && news) continue;
        if (through === undefined) return heldShort;
        after = through;
      }
    } finally {
      if (whole.size > 0) await rm(staging, { recursive: true, force: true });
    }
  }

  private async write(dir: string, file: Piece): Promise<boolean> {
    if (!(await sessionHere(dir, file.name))) return false;
    // A facts file is only ever put here whole.
    if (helperFile(file.name)?.kind === "facts" && endOf(file) < file.size) return false;
    return writeInside(dir, file.name, file);
  }

  private async replacePiece(
    dir: string,
    staging: string,
    file: Piece,
    again: WholeCopy,
  ): Promise<boolean> {
    again.seen = true;
    if (!(await writeInside(staging, file.name, file))) return false;
    again.end = endOf(file);
    if (again.end < file.size) return true;
    if (!(await sessionHere(dir, file.name))) return false;
    if (!(await moveInside(join(staging, ...file.name.split("/")), dir, file.name))) return false;
    again.done = true;
    return true;
  }
}

async function sessionHere(dir: string, name: string): Promise<boolean> {
  const session = helperFile(name)?.session;
  return session !== undefined && (await pathExists(join(dir, `${session}.jsonl`)));
}

async function heldOf(dir: string, name: string): Promise<{ offset: number; digest?: string }> {
  const path = join(dir, ...name.split("/"));
  if (helperFile(name)?.kind === "facts") {
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    return { offset: bytes.length, digest: digestOf(bytes) };
  }
  return { offset: (await lstat(path).catch(() => undefined))?.size ?? 0 };
}

function endOf(file: Piece): number {
  return file.offset + Buffer.byteLength(file.data, "base64");
}

function digestOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
