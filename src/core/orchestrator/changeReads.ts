import type { Card } from "@shared/cards";
import type { ChangedFile, ChangeFileLines, ChangeFiles } from "@shared/changeLines";
import { markHidden } from "@shared/hiddenCharacters";
import { changeCountFrom } from "../batches/countFrom";
import type { TaskRecord } from "../storage/taskRecords";
import { changedFiles, describedFiles, type FileChange } from "../workspace/changedFiles";
import { resolveCommit } from "../workspace/changeReading";
import { filePatch, hunksOf, linesPage } from "../workspace/fileLines";
import { git, gitAtUsualPriority, REMOTE_TIMEOUT_MS } from "../workspace/git";
import { pathExists } from "../workspace/worktreeLink";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { ownChangeLines } from "./ownChangeLines";
import { reviewedTaskOf } from "./reviewCard";

/** How many opened changes' file lists are kept, the newest used: each page of lines looks its file up. */
const LISTS_KEPT = 16;

/** How often a counted version is fetched from another computer, each wait twice the last, up to an hour. */
const MOST_BRINGS = 10;

type Reads = Pick<
  CrewSupervisorOptions,
  "tasks" | "cardStore" | "repos" | "workspace" | "machines"
>;

/** The change a card is about, as the home's own record has it. */
export type CardChange = {
  /** The version the card offers now. */
  version: string | undefined;
  /** The project it merges into, when that is not the task's own. */
  repoId?: string | undefined;
};

/** A version with the base its count was taken from, in a clone here that holds both. */
type Opened = { dir: string; base: string; head: string };
type Missing = { computer?: string };

/**
 * The two reads behind a merge card's line count (docs/card-authoring.md,
 * "Reading a change's lines"): the files of the card's change, then one
 * file's lines. Both start at the home's record of the card - its task, the
 * versions that task offered and the base each was counted from - never at
 * its body, and name a file by its place in the list, so no request reaches
 * another task's change or another file. Someone waits on each, so their gits
 * run at a program's usual priority, unlike the count's own.
 */
export class ChangeReads {
  private readonly lists = new Map<
    string,
    Promise<{ files: FileChange[]; shown: ChangedFile[] }>
  >();
  /** Each task's counted version on another computer: how often it was asked for, and when to look again. */
  private readonly brought = new Map<string, { head: string; tries: number; next: number }>();

  constructor(
    private readonly options: Reads,
    /** The change the card is about, as its fact strip reads it (`SettleFacts.changeOf`). */
    private readonly changeOf: (card: Card, record: TaskRecord) => Promise<CardChange>,
    private readonly now: () => number = Date.now,
  ) {}

  /** The files of the card's change at `version`, or at the one it offers now. */
  files(cardId: string, version?: string): Promise<ChangeFiles> {
    return gitAtUsualPriority(() => this.readFiles(cardId, version));
  }

  private async readFiles(cardId: string, version?: string): Promise<ChangeFiles> {
    const asked = await this.asked(cardId, version);
    const opened = await this.open(asked);
    if (!("dir" in opened)) return { state: "unavailable", ...opened };
    const list = await this.list(opened).catch(() => undefined);
    if (!list) return { state: "unavailable" };
    const { newest } = asked;
    return {
      state: "ready",
      version: opened.head,
      ...(newest && newest !== opened.head ? { newer: newest } : {}),
      files: list.shown,
    };
  }

  /** A page of one file's lines, from its line `from` on. */
  lines(...asked: Parameters<ChangeReads["readLines"]>): Promise<ChangeFileLines> {
    return gitAtUsualPriority(() => this.readLines(...asked));
  }

  private async readLines(
    cardId: string,
    version: string,
    file: number,
    from: number,
  ): Promise<ChangeFileLines> {
    const opened = await this.open(await this.asked(cardId, version));
    if (!("dir" in opened)) return { state: "unavailable", ...opened };
    const list = await this.list(opened).catch(() => undefined);
    if (!list) return { state: "unavailable" };
    const change = list.files[file];
    if (!change) throw new Error("This change has no such file.");
    if (!change.lines) return { state: "ready", hunks: [], next: null };
    try {
      const patch = await filePatch(opened.dir, opened.base, opened.head, change);
      return { state: "ready", ...linesPage(hunksOf(patch), from) };
    } catch (caught) {
      return (caught as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        ? { state: "large" }
        : { state: "unavailable" };
    }
  }

  /**
   * Brings a counted version's branch here from the computer it runs on, so
   * it still opens with that computer gone. Asked for after each count, in
   * turns of its own (`SettleFacts.bringing`), which bound how many happen at
   * once and run one per task. A version found
   * here is never asked for again; one whose fetch failed is, by a later
   * recount, at most `MOST_BRINGS` times.
   */
  async bringHomeOnce(taskId: string): Promise<void> {
    const record = this.options.tasks.get(taskId);
    const head = record?.delivery?.changeLines?.head;
    if (!record?.deviceId || !head) return;
    const last = this.brought.get(taskId);
    const tries = last?.head === head ? last.tries : 0;
    if (last?.head === head && this.now() < last.next) return;
    const wait = tries < MOST_BRINGS ? Math.min(2 ** tries, 60) * 60_000 : Number.POSITIVE_INFINITY;
    this.brought.set(taskId, { head, tries: tries + 1, next: this.now() + wait });
    if (await this.holding(record, undefined, head)) {
      this.brought.set(taskId, { head, tries, next: Number.POSITIVE_INFINITY });
      return;
    }
    if (tries < MOST_BRINGS)
      await this.options.machines?.bringBranchHome(taskId).catch(() => undefined);
  }

  /** The card's task and the version asked of it: refused unless this home recorded it for that task. */
  private async asked(cardId: string, version: string | undefined) {
    const card = this.options.cardStore.get(cardId);
    const taskId = card && (reviewedTaskOf(card, this.options.tasks) ?? card.taskId);
    const record = taskId ? this.options.tasks.get(taskId) : undefined;
    if (!card || !record) throw new Error("This card has no change.");
    const { version: newest, repoId } = await this.changeOf(card, record);
    const delivery = record.delivery;
    if (
      version !== undefined &&
      version !== newest &&
      version !== delivery?.headSha &&
      version !== delivery?.changeLines?.head &&
      !delivery?.completionOffers?.some((offer) => offer.headSha === version) &&
      !this.versionsOf(record).some(({ head }) => head === version)
    )
      throw new Error("This card's change has no such version.");
    return { record, repoId, newest, head: version ?? newest };
  }

  private versionsOf(record: TaskRecord) {
    return this.options.tasks.changesFor(record.id).flatMap((change) => change.versions);
  }

  /** The clone here that holds `head`, among the folders this home has for the task. */
  private async holding(
    record: TaskRecord,
    repoId: string | undefined,
    head: string,
    more: readonly (string | undefined)[] = [],
  ): Promise<string | undefined> {
    for (const dir of new Set([...this.foldersOf(record, repoId), ...more]))
      if (dir && (await pathExists(dir)) && (await resolveCommit(dir, head)) === head) return dir;
    return undefined;
  }

  private foldersOf(record: TaskRecord, repoId: string | undefined): (string | undefined)[] {
    const project = repoId ?? record.repoId;
    return [
      project ? this.options.repos.get(project)?.path : undefined,
      ...(repoId && repoId !== record.repoId ? [] : [record.repoDir]),
    ];
  }

  private async open(asked: {
    record: TaskRecord;
    repoId: string | undefined;
    head: string | undefined;
  }): Promise<Opened | Missing> {
    const { record, repoId, head } = asked;
    if (!head) return {};
    const dir =
      (await this.holding(record, repoId, head)) ?? (await this.fetched(record, repoId, head));
    if (!dir)
      return record.deviceId && this.options.machines
        ? { computer: this.options.machines.nameOf(record.deviceId) }
        : {};
    const base = await this.baseOf(record, dir, head);
    return base ? { dir, base, head } : {};
  }

  /**
   * A version no folder here holds: the task's branch from the computer it
   * runs on, then the version itself from where the project lives.
   */
  private async fetched(
    record: TaskRecord,
    repoId: string | undefined,
    head: string,
  ): Promise<string | undefined> {
    const brought = record.deviceId
      ? await this.options.machines?.bringBranchHome(record.id).catch(() => undefined)
      : undefined;
    const held = await this.holding(record, repoId, head, [brought]);
    if (held) return held;
    let dir: string | undefined;
    for (const folder of this.foldersOf(record, repoId))
      if (!dir && folder && (await pathExists(folder))) dir = folder;
    if (!dir || !/^[0-9a-f]{40,64}$/.test(head)) return undefined;
    const remotes = await git(dir, ["remote"]).catch(() => "");
    if (!remotes.split("\n").includes("origin")) return undefined;
    await git(
      dir,
      ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", head],
      { env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs: REMOTE_TIMEOUT_MS },
    ).catch(() => "");
    return this.holding(record, repoId, head);
  }

  /**
   * The commit this version's count was taken from, so its files add up to
   * that count: the recorded one, made again here when only another computer
   * has it. Undefined when it cannot be had, or when counting again answers
   * another number than the card shows.
   */
  private async baseOf(record: TaskRecord, dir: string, head: string): Promise<string | undefined> {
    const kept = record.delivery?.changeLines;
    const counted =
      kept?.head === head
        ? kept
        : this.versionsOf(record).findLast((version) => version.head === head)?.checks?.lines;
    if (counted && (await resolveCommit(dir, counted.base))) return counted.base;
    const batch = record.repoId ? this.options.repos.get(record.repoId)?.batch : undefined;
    const { bases: batchBases, ownEarlier } = batch
      ? changeCountFrom(batch, record.id, head)
      : { bases: [], ownEarlier: [] };
    const { tasks, workspace } = this.options;
    const again = await ownChangeLines(
      { tasks, workspace },
      { ...record, repoDir: dir },
      {
        head,
        batchBases,
        ownEarlier,
        defaultBranch: await workspace.taskReviewBase(dir, record.id, false).catch(() => undefined),
      },
    ).catch(() => undefined);
    if (!again) return undefined;
    const same = !counted || (again.added === counted.added && again.deleted === counted.deleted);
    return same ? again.base : undefined;
  }

  private list({ dir, base, head }: Opened) {
    const key = [dir, base, head].join("\0");
    const kept = this.lists.get(key);
    this.lists.delete(key);
    const list =
      kept ??
      changedFiles(dir, base, head)
        .then(async (files) => ({ files, shown: await describedFiles(dir, files, markHidden) }))
        .catch((caught) => {
          this.lists.delete(key);
          throw caught;
        });
    this.lists.set(key, list);
    for (const oldest of this.lists.keys()) {
      if (this.lists.size <= LISTS_KEPT) break;
      this.lists.delete(oldest);
    }
    return list;
  }
}
