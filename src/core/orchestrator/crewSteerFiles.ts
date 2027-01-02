import type { AttachmentRef } from "@shared/attachments";
import type { TurnImage } from "@shared/cards";
import type { AskedResponsePolicy, ResponsePolicy } from "@shared/crewResponses";
import { said, saidLine } from "@shared/i18n/said";
import type { CREWMATE_TAB_VIA, TASK_CARD_VIA } from "@shared/provenance";
import type { MessageFile } from "../overflow";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import type { ReplyFilesCrossing } from "./captainWakes";
import type { CrewCore } from "./crewCore";
import type { SteerDelivery, SteerSource } from "./crewRuntime";
import { crewmateFiles, pictureHost } from "./messageHandover";
import { handOverFiles, handOverMore } from "./pictureHandover";
import {
  CAPTAIN_FILES_MISSING,
  type Crossing,
  crossingOf,
  mapGuidance,
  replyCrossingOf,
  type WakeBody,
  withFilesCrossing,
  withHandedNamed,
} from "./wakes";

/** What a sender says about a message besides its words. */
export type CrewSteerSource = {
  via?: "tool" | "card" | "thread" | typeof TASK_CARD_VIA | typeof CREWMATE_TAB_VIA;
  decision?: string | null;
  cardId?: string | null;
  /** The panel the captain moved it from, by its title. */
  panel?: string;
  /** The Firstmate steers in a turn that carries the captain's own words. */
  captainWords?: boolean;
  images?: TurnImage[];
  /** The message's own copies of `images`, kept when it was accepted. */
  attachments?: AttachmentRef[];
  /** The text files the captain sent with it, pasted or dropped. */
  files?: readonly MessageFile[];
  /** Non-text or >5 MB kept files and file references attached to the message. */
  attachedFiles?: readonly MessageFile[];
  /** The captain's messages a first mate steer names, which its record accepts on the task. */
  asks?: readonly string[];
  /** How many of those messages' pictures were left out because their saved copy could not be read. */
  gone?: number;
  /** First mate tool messages expect answers; host/captain steers do not. */
  response?: AskedResponsePolicy;
  /**
   * The first mate's tool answers once the message is recorded and
   * delivers it behind that answer (INF-3060): `recorded-sending`.
   */
  behind?: boolean;
};

/** A steer's source once checked: its card reference names a lifecycle. */
export type CheckedSteerSource = Omit<CrewSteerSource, "response"> & {
  response?: ResponsePolicy | undefined;
};

/**
 * The files a lane's messages wait on (docs/inbox.md): hand-overs, and the
 * pictures and files still crossing to a task's folder, which hold its lane.
 * `CrewSteer` records and delivers the messages.
 */
export abstract class CrewSteerFiles {
  /**
   * A task's hand-overs of files still crossing (INF-3060), the last of
   * them: its lane is held until it ends (`handingOver`), so every message
   * recorded on it meanwhile is read after the files, in the order sent.
   */
  private readonly handing = new Map<string, Promise<void>>();

  /** Lane rows whose pictures and files past those that ride this launch is copying. */
  private readonly crossingRows = new Set<number>();

  /** Lane rows whose captain's reply's files this launch is copying (`crossReplyFiles`). */
  private readonly replyRows = new Set<number>();

  /**
   * Tasks whose lane holds a steer a past launch recorded with copies still to cross
   * (`resumeCrossing`): the lane is held, as `handingOver` reads it, until they cross again.
   */
  private readonly owed = new Set<string>();

  constructor(protected readonly core: CrewCore) {}

  abstract steerCrewmate(
    taskId: string,
    message: WakeBody,
    actor?: "firstmate" | "captain",
    source?: CrewSteerSource,
  ): Promise<SteerDelivery>;

  protected abstract sendSteer(
    taskId: string,
    message: WakeBody,
    actor: "firstmate" | "captain",
    source: CheckedSteerSource,
    held?: boolean,
    onHeld?: (inboxId: number) => void,
  ): Promise<SteerDelivery>;

  protected abstract checkSteer(
    taskId: string,
    actor: "firstmate" | "captain",
    source: CrewSteerSource,
  ): CheckedSteerSource;

  protected abstract destinationRefusal(
    taskId: string,
    source: CheckedSteerSource,
  ): string | undefined;

  protected abstract settleRecord(taskId: string): void;

  protected abstract steerRefusal(taskId: string, actor: SteerSource["actor"]): string | undefined;

  protected abstract waitsToStart(record: TaskRecord): boolean;

  /** Whether a hand-over of files to the task is still crossing, which holds its lane. */
  handingOver(taskId: string): boolean {
    return this.handing.has(taskId) || this.owed.has(taskId);
  }

  /**
   * A quit or crash cut off a steer's copies on their way to its task's folder: its row keeps
   * what was still crossing, so a launch holds each such lane before anything on it can be read,
   * and copies them again once the task's computer can take them (`resumeOwed`, which each sweep
   * of the lane also runs, so a computer out of reach now takes them once it is back).
   */
  resumeCrossing(): void {
    for (const taskId of this.core.options.inbox.recipientsWithRows())
      if (
        this.core.options.inbox
          .allFor(taskId)
          .some(
            (row) =>
              (!this.crossingRows.has(row.id) && crossingOf(row.facts)) ||
              (!this.replyRows.has(row.id) && replyCrossingOf(row.facts)),
          )
      )
        this.owed.add(taskId);
    for (const taskId of [...this.owed]) this.resumeOwed(taskId);
  }

  /** Copies an owed lane's steers' crossings again once the task's computer is in reach. */
  resumeOwed(taskId: string): void {
    if (!this.owed.has(taskId) || this.core.disposed()) return;
    const record = this.core.options.tasks.get(taskId);
    const open = record !== undefined && !TaskService.isClosed(record);
    if (open && this.core.facts.outOfReach(taskId)) return;
    this.owed.delete(taskId);
    if (!open) return;
    for (const row of this.core.options.inbox.allFor(taskId)) {
      if (!row.facts) continue;
      const crossing = crossingOf(row.facts);
      if (crossing && !this.crossingRows.has(row.id))
        void this.crossOver(
          taskId,
          row.id,
          { facts: row.facts, ...(row.ways ? { ways: row.ways } : {}) },
          crossing,
          crossing.gone,
        );
      // Queued after the row's pictures, the order its first send copied them in
      // (`steerReplyWithFiles`): naming the pictures revises the row as it stood when their copy
      // began, so naming them after the files would undo the files' naming.
      const reply = replyCrossingOf(row.facts);
      if (!reply || this.replyRows.has(row.id)) continue;
      this.replyRows.add(row.id);
      this.crossReplyFiles(taskId, Promise.resolve(row.id), reply.crossing, (why) =>
        this.core.cardActions.replyNotDelivered(taskId, reply.title, why),
      );
    }
  }

  /**
   * A hand-over ended: its lane goes on, and what waited on it is read now
   * as any message on the lane is - by the idle crewmate, steered into the
   * turn running, or by the crewmate resumed for it (`sweepTaskLane`). A
   * started task in the backlog is resumed for it as for any first mate
   * message, reading only what a send let through (`CrewFacts.admit`). A
   * task that has not started reads it after its brief.
   */
  private handOverEnded(taskId: string, crossing: Promise<void>): void {
    if (this.handing.get(taskId) !== crossing) return;
    this.handing.delete(taskId);
    if (this.core.disposed()) return;
    const task = this.core.tasks.get(taskId);
    if (task?.session && !task.turn.closing && !task.turn.busy) {
      this.core.turns.deliverPendingToTask(task);
      return;
    }
    const record = this.core.options.tasks.get(taskId);
    // A backlog task reopens only for a send it let through: copies a launch made again after a
    // quit, which forgot every send's admission, wait for its Start with the conversation closed.
    if (
      !task?.session &&
      record &&
      this.core.facts.inBacklog(taskId) &&
      this.core.facts.admitted(taskId) !== undefined &&
      TaskService.canOpen(record) &&
      !this.core.facts.laneHeld(taskId)
    ) {
      void this.core.sessions
        .resumeTask(taskId, "lane-resume")
        .then((resumed) => this.core.turns.deliverPendingToTask(resumed))
        .catch(() => {
          // The rows are durable; the next first mate message or Start delivers them.
        });
      return;
    }
    void this.core.watch.sweepTaskLane(taskId, this.core.now());
  }

  /**
   * The first mate's steer with files_from (INF-3060): the steer's and the
   * hand-over's checks answer now, and the message is recorded on the
   * task's lane now, after a line about the files, so a quit loses
   * neither. The lane is held while the copy, which can take a minute to
   * another computer, goes on behind the tool's answer; the line then says
   * where the files are, and the crewmate reads it and every message
   * behind it. A task that has not started - its start runs behind an
   * earlier answer, it waits for its turn, or its start failed and it waits
   * open for its retry - takes the files once it has started. A hand-over that fails leaves the line
   * saying the files did not arrive, and the first mate hears so in one
   * [fm-op].
   */
  async steerAfterFiles(
    fromTask: string,
    taskId: string,
    message: string,
    source: Parameters<CrewSteer["steerCrewmate"]>[3] = {},
  ): Promise<void> {
    const checked = this.checkSteer(taskId, "firstmate", source);
    this.settleRecord(taskId);
    const refused = this.steerRefusal(taskId, "firstmate");
    if (refused) throw new Error(refused);
    // What only the source task decides answers now, even while the target
    // waits to start; its folder is there only once it has started.
    const { from } = await this.core.sessions.handSource(fromTask);
    const fromHandle = from.key || from.id;
    const target = this.core.options.tasks.get(taskId);
    const ready =
      target && this.waitsToStart(target)
        ? undefined
        : await this.core.sessions.prepareHandFiles(from.id, taskId);
    // The task may have been placed while the files were prepared: checked again before the lane changes.
    const placedMeanwhile = this.destinationRefusal(taskId, checked);
    if (placedMeanwhile) throw new Error(placedMeanwhile);
    let files: number | undefined = ready?.files;
    let arrived = 0;
    let resolveLine: (inboxId: number) => void = () => {};
    const line = new Promise<number>((resolve) => {
      resolveLine = resolve;
    });
    const before = this.handing.get(taskId) ?? Promise.resolve();
    const crossing = before.then(async () => {
      const lineId = await line;
      // The message was refused as it was recorded: nothing to hand on.
      if (lineId < 0) return;
      try {
        // A start that fails leaves the task open for its retry, which the
        // files wait for too.
        for (
          let record = this.core.options.tasks.get(taskId);
          !ready && record && this.waitsToStart(record) && !this.core.disposed();
          record = this.core.options.tasks.get(taskId)
        )
          await this.core.starts.nextStart(taskId);
        const handover = ready ?? (await this.core.sessions.prepareHandFiles(from.id, taskId));
        files = handover.files;
        const handed = await handover.copy((count) => {
          arrived = count;
        });
        // The line was held with the lane, so no turn has it yet.
        if (!this.core.options.inbox.revise(lineId, handed))
          this.core.options.inbox.enqueue(taskId, handed);
      } catch (caught) {
        const record = this.core.options.tasks.resolve(taskId);
        this.core.hooks().notifyOp(
          {
            facts: {
              kind: "handover-failed",
              task: { id: record?.id ?? taskId, title: record?.title ?? taskId },
              from: fromHandle,
              error: caught instanceof Error ? caught.message : String(caught),
              arrived,
              ...(files !== undefined ? { files } : {}),
            },
          },
          "agent",
          record?.id ?? taskId,
        );
      }
    });
    // Held from here: nothing recorded on the lane is read before the files.
    this.handing.set(taskId, crossing);
    void crossing.then(() => this.handOverEnded(taskId, crossing));
    // Until the files arrive, the line says what is true if they never do.
    const lineId = this.core.options.inbox.enqueue(taskId, handoverMissingLine(fromHandle));
    try {
      await this.sendSteer(taskId, message, "firstmate", checked, true);
    } catch (caught) {
      this.core.options.inbox.withdraw([lineId]);
      resolveLine(-1);
      throw caught;
    }
    resolveLine(lineId);
  }

  /**
   * Copies a recorded steer's crossing into the task's folder and names what arrived on its row
   * (`withHandedNamed`), holding the lane until then. An accepted steer stays accepted: a copy that
   * does not arrive is counted or named on its row, and the words and every copy that did arrive
   * still go. `gone` counts its pictures whose saved copy was gone before it was recorded.
   */
  protected crossOver(
    taskId: string,
    rowId: number,
    body: WakeBody,
    crossing: Crossing,
    gone: number,
  ): Promise<void> {
    const more = crossing.pictures ?? [];
    const keptFiles = crossing.files ?? [];
    this.crossingRows.add(rowId);
    const before = this.handing.get(taskId) ?? Promise.resolve();
    const host = pictureHost(this.core, taskId);
    const copied = Promise.all([
      more.length > 0
        ? handOverMore(host, more).catch(() => ({ handed: [], missing: more.length }))
        : Promise.resolve({ handed: [], missing: 0 }),
      keptFiles.length > 0
        ? handOverFiles(host, keptFiles).catch(() => ({
            handed: [],
            missing: keptFiles.map((file) => ({ name: file.name, bytes: file.bytes })),
          }))
        : Promise.resolve({ handed: [], missing: [] }),
    ])
      .then(([pics, files]) => {
        this.core.options.inbox.revise(
          rowId,
          withHandedNamed(body, pics.handed, pics.missing + gone, {
            handedFiles: files.handed,
            missingFiles: files.missing,
          }),
        );
        if (pics.missing + gone) this.tellPicturesMissing(taskId, pics.missing + gone);
      })
      .catch(() => undefined)
      .finally(() => this.crossingRows.delete(rowId));
    const ended = Promise.all([before, copied]).then(() => undefined);
    this.handing.set(taskId, ended);
    void ended.then(() => this.handOverEnded(taskId, ended));
    return copied;
  }

  /**
   * The feed's one line when some of an accepted steer's pictures did not reach its task's folder.
   * It says the message is kept, not read: the lane may still hold it.
   */
  private tellPicturesMissing(taskId: string, missing: number): void {
    const crewmate =
      this.core.tasks.get(taskId)?.crewmate || this.core.options.tasks.get(taskId)?.key || taskId;
    this.core.options.broadcastEvent({
      type: "firstmate_note",
      ...saidLine(said("crewmatePicturesMissing", { crewmate, count: missing })),
      taskId,
    });
  }

  /**
   * A captain's reply under a card with text, kept, or referenced files, already accepted on its
   * thread: text files on this computer and reference-only replies ride immediately; kept non-text
   * files (on home and work computers alike) and text files to another computer hold the lane
   * while they cross into the task's hand-over folder, then revise the row with their paths. Until
   * then the row keeps them (`filesCrossing`), so a launch after a quit copies them again
   * (`resumeCrossing`).
   */
  async steerReplyWithFiles(
    taskId: string,
    reply: (files?: string) => WakeBody,
    block: string,
    kept: readonly MessageFile[],
    source: NonNullable<Parameters<CrewSteer["steerCrewmate"]>[3]>,
    failed: (why: string) => void,
  ): Promise<void> {
    const hasBinary = kept.some((file) => file.kind === "file");
    const hasText = kept.some((file) => file.kind === "text");
    if (
      kept.length === 0 ||
      (!hasBinary && (!hasText || this.core.facts.machineOf(taskId) === LOCAL_MACHINE_ID))
    ) {
      const withRefs = kept.some((file) => file.kind === "reference")
        ? await crewmateFiles(this.core, taskId, block, kept)
        : block;
      await this.steerCrewmate(taskId, reply(withRefs || undefined), "captain", source);
      return;
    }
    const checked = this.checkSteer(taskId, "captain", source);
    let resolveRow: (inboxId: number) => void = () => {};
    const row = new Promise<number>((resolve) => {
      resolveRow = resolve;
    });
    const crossing: ReplyFilesCrossing = { block, files: [...kept] };
    this.crossReplyFiles(taskId, row, crossing, failed);
    let rowId = -1;
    try {
      await this.sendSteer(
        taskId,
        withFilesCrossing(reply(CAPTAIN_FILES_MISSING), crossing),
        "captain",
        checked,
        true,
        (id) => {
          rowId = id;
          this.replyRows.add(id);
        },
      );
    } finally {
      resolveRow(rowId);
    }
  }

  /**
   * Copies a held reply's files into its task's folder once every hand-over before it on the lane
   * has ended, and names them on its row (`reviseFiles`), holding the lane until then. `row` is the
   * reply's row once recorded, or -1 when it was not. A copy that cannot cross leaves the row
   * saying they did not arrive, with its crossing, which the next launch tries again while the row
   * is still unread.
   */
  private crossReplyFiles(
    taskId: string,
    row: Promise<number>,
    crossing: ReplyFilesCrossing,
    failed: (why: string) => void,
  ): void {
    const before = this.handing.get(taskId) ?? Promise.resolve();
    const ended = before.then(async () => {
      const rowId = await row;
      if (rowId < 0) return;
      try {
        this.reviseFiles(
          rowId,
          await crewmateFiles(this.core, taskId, crossing.block, crossing.files),
        );
      } catch (caught) {
        failed(caught instanceof Error ? caught.message : String(caught));
      } finally {
        this.replyRows.delete(rowId);
      }
    });
    this.handing.set(taskId, ended);
    void ended.then(() => this.handOverEnded(taskId, ended));
  }

  /**
   * A held reply's row, its files arrived: its `files` fact now carries them, beneath whatever
   * wraps the reply (kept pictures, a guidance mark); its words and every other fact stay as typed.
   */
  private reviseFiles(rowId: number, there: string): void {
    const kept = this.core.options.inbox.get(rowId);
    if (!kept?.facts || kept.deliveredAt !== null) return;
    this.core.options.inbox.revise(rowId, {
      facts: mapGuidance(kept.facts, (facts) => {
        if (facts.kind !== "thread-reply") return facts;
        const { filesCrossing: _crossed, ...reply } = facts;
        return { ...reply, files: there };
      }),
      ...(kept.ways ? { ways: kept.ways } : {}),
    });
  }
}

/**
 * The line a hand-over's message is read after while its files cross, as it
 * stands if they never arrive: a quit or a failure leaves it so.
 */
function handoverMissingLine(from: string): string {
  return `Files from ${from} were to come with the message below, but they did not arrive. If you need them, say so in your report.`;
}
