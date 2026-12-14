import {
  PLACED_EVENTS_MAX_PER_REQUEST,
  type PlacedEvent,
  type PlacedEventRecord,
  placedEventsAnswerSchema,
} from "@shared/work";
import { checkAntigravitySave, eventsForHome } from "../antigravity/placedContract";
import { HomeLinkStoppedError } from "../devices/homeLink";
import type { SessionEvent } from "../session/session";
import type { OutboxPlace } from "./outboxRead";
import { OUTBOX_RETRY_MS } from "./outboxWriter";
import type { PlacedTaskState } from "./placedTasks";
import type { SessionHostOptions } from "./sessionHostOptions";

type Flush = { seq: number; resolve: () => void; reject: (error: Error) => void };

/** The most one request carries, in outbox bytes, unless its one event is larger. */
const REPLAY_PAGE_BYTES = 512 * 1024;

/**
 * The most every task's requests carry at once, in outbox bytes: a start
 * after a long time out of reach sends every task's waiting events, and
 * each request holds its events until the home answers.
 */
export const REPLAY_BUDGET_BYTES = 8 * 1024 * 1024;

export type OutboxTask = {
  readonly task: string;
  state: PlacedTaskState;
  /** The events after `synced`, not yet on disk; those before it are read from the outbox. */
  outbox: PlacedEventRecord[];
  /** The line of the newest event sent, to read the outbox on from; none read it from its start. */
  replayed?: OutboxPlace;
  /** Events not yet asked of the outbox's writer. */
  unwritten: PlacedEventRecord[];
  /** The newest event number on disk here: only events up to it are sent (`PlacedTasks.keepEvents`). */
  synced: number;
  /** The newest number the home said it has. */
  through: number;
  sending: boolean;
  /** The home refused this task's events; nothing more is sent until it is in reach again. */
  refused: boolean;
  flushes: Flush[];
  /** Its folder was removed (`inf:session:remove`): nothing of it is written again. */
  removed: boolean;
};

/** What a task's outbox past its `kept` says at a start (`SessionHostOutbox.fromDisk`). */
type OnDisk = {
  /** The newest event number, of the state or the outbox. */
  seq: number;
  /** Some event past `kept` is still to go. */
  pending: boolean;
  /** A continuation began and has not ended. */
  continuing: boolean;
};

/** One request's events, read from the outbox, and the bytes of their lines. */
type Page = { records: PlacedEventRecord[]; places: OutboxPlace[]; bytes: number };

/** What a save's check reads of a task (`checkAntigravitySave`). */
type SaveHeld = OutboxTask & { backend: string | null };

type OutboxHost = {
  held: () => Iterable<OutboxTask>;
  now: () => number;
  log: (line: string) => void;
  stopped: () => boolean;
  live: () => boolean;
  updateHolding: () => boolean;
  homeTakesAntigravity: () => boolean;
};

export class SessionHostOutbox {
  private writeTimer: NodeJS.Immediate | undefined;
  /** What every request asked and not yet answered carries, in outbox bytes. */
  private replayBytes = 0;
  /** Tasks the budget held back, oldest first: each answer sends theirs first. */
  private heldBack: OutboxTask[] = [];
  /** Tasks whose outbox could not be read, each waiting on its one retry. */
  private readonly rereads = new Set<OutboxTask>();

  constructor(
    private readonly options: Pick<SessionHostOptions, "tasks" | "ask">,
    private readonly host: OutboxHost,
  ) {}

  /**
   * What the task's outbox past its `kept` says, read a line at a time and
   * never held: a computer that was out of reach for long can have more
   * events waiting than its memory holds.
   */
  fromDisk(task: string, state: PlacedTaskState): OnDisk {
    // Older folders have the boundaries in their outbox but no state flag yet.
    const found: OnDisk = {
      seq: Math.max(state.seq, state.kept),
      pending: false,
      continuing: state.continuing === true,
    };
    this.options.tasks.scanOutbox(task, ({ seq, event }) => {
      if (seq <= state.kept) return true;
      found.pending = true;
      found.seq = Math.max(found.seq, seq);
      if (event.type === "continuation_started") found.continuing = true;
      else if (event.type === "continuation_ended") found.continuing = false;
      return true;
    });
    return found;
  }

  /**
   * `checkAntigravitySave` over every event each task has yet to send: those
   * up to `synced` are no longer held, only in the outbox.
   */
  checkSave(held: Iterable<SaveHeld>): void {
    for (const each of held) {
      checkAntigravitySave([each]);
      if (each.removed || each.synced <= Math.max(each.through, each.state.kept)) continue;
      this.options.tasks.scanOutbox(each.task, (record) => {
        checkAntigravitySave([{ ...each, outbox: [record] }]);
        return record.seq < each.synced;
      });
    }
  }

  clearWriteTimer(): void {
    if (this.writeTimer) clearImmediate(this.writeTimer);
    this.writeTimer = undefined;
  }

  /** One thing the conversation did, numbered, kept until the home keeps it, and sent. */
  record(held: OutboxTask, event: SessionEvent | PlacedEvent): void {
    const seq = held.state.seq + 1;
    held.state = {
      ...held.state,
      seq,
      ...(event.type === "continuation_started" ? { continuing: true as const } : {}),
      ...(event.type === "continuation_ended" ? { continuing: undefined } : {}),
      // A turn starts here, from the home's prompt or by itself, while no
      // save holds: what an update's save did is over (`markStop`).
      ...((event.type === "turn_started" || event.type === "continuation_started") &&
      !this.host.updateHolding()
        ? { updateStop: undefined }
        : {}),
    };
    const record: PlacedEventRecord = { seq, at: this.host.now(), event: event as PlacedEvent };
    held.outbox.push(record);
    held.unwritten.push(record);
    // Keep the boundary even if the home acknowledges and trims its outbox entry.
    if (event.type === "continuation_started" || event.type === "continuation_ended")
      this.writeOut(held);
    // A burst of words is one write.
    if (!this.writeTimer)
      this.writeTimer = setImmediate(() => {
        this.writeTimer = undefined;
        for (const each of this.host.held()) this.writeEvents(each);
      });
    this.pump(held);
  }

  writeEvents(held: OutboxTask): void {
    if (held.unwritten.length === 0 || held.removed) return;
    const records = held.unwritten;
    held.unwritten = [];
    try {
      this.options.tasks.keepEvents(held.task, records);
    } catch (error) {
      // Asked again with the next ones: a later event is never on disk before these.
      held.unwritten = [...records, ...held.unwritten];
      this.host.log(`could not keep ${held.task}'s events: ${messageOf(error)}`);
    }
  }

  /** The events and the state, asked of the outbox's writer in that order (`PlacedTasks.saveState`). */
  writeOut(held: OutboxTask): void {
    if (held.removed) return;
    this.writeEvents(held);
    try {
      this.options.tasks.saveState(held.task, held.state);
    } catch (error) {
      this.host.log(`could not keep ${held.task}'s state: ${messageOf(error)}`);
    }
  }

  /** Sends the next events the home does not have, one request at a time. */
  pump(held: OutboxTask): void {
    if (held.sending || held.refused || held.removed || this.rereads.has(held)) return;
    if (this.host.stopped() || !this.host.live()) return;
    // On disk before it is sent: what the home has not kept survives a quit,
    // and a start after a power loss never numbers an event the home holds.
    const after = Math.max(held.through, held.state.kept);
    if (held.synced <= after) {
      this.settleFlushes(held);
      return;
    }
    const room = Math.min(REPLAY_PAGE_BYTES, REPLAY_BUDGET_BYTES - this.replayBytes);
    if (room <= 0) {
      if (!this.heldBack.includes(held)) this.heldBack.push(held);
      return;
    }
    const page = this.readPage(held, room);
    if (!page) return;
    const batch = eventsForHome(
      { ...held, outbox: page.records },
      this.host.homeTakesAntigravity(),
    );
    if (batch.length === 0) {
      this.settleFlushes(held);
      return;
    }
    // The next request reads on from here once the home has these; it reads
    // the outbox from its start when the home took fewer (`through`).
    held.replayed = page.places[batch.length - 1];
    const { bytes } = page;
    this.replayBytes += bytes;
    held.sending = true;
    this.options
      .ask("inf:work:events", [{ task: held.task, events: batch }])
      .then(
        (raw) => {
          // Stopping first: the run that starts next from this folder may
          // already have gone on, so this answer writes nothing over it; that
          // run sends again what the home had not kept, and the home skips
          // what it has (INF-151).
          if (held.removed || this.host.stopped()) return;
          const answer = placedEventsAnswerSchema.parse(raw);
          held.through = Math.min(answer.through, held.state.seq);
          const kept = Math.min(answer.kept, held.state.seq);
          if (kept > held.state.kept) {
            held.state = { ...held.state, kept };
            held.outbox = held.outbox.filter((record) => record.seq > kept);
            // Each event the state numbers is asked of the writer before it.
            this.writeEvents(held);
            try {
              this.options.tasks.trim(held.task, kept);
              this.options.tasks.saveState(held.task, held.state);
            } catch (error) {
              this.host.log(`could not forget ${held.task}'s kept events: ${messageOf(error)}`);
            }
          }
        },
        (error: unknown) => {
          if (this.host.stopped()) return;
          held.refused = true;
          this.host.log(`the home refused ${held.task}'s events: ${messageOf(error)}`);
          if (held.state.closed) this.letGoOfEvents(held);
        },
      )
      .finally(() => {
        held.sending = false;
        this.replayBytes -= bytes;
        this.settleFlushes(held);
        for (const each of this.heldBack.splice(0)) this.pump(each);
        this.pump(held);
      });
  }

  /**
   * The synced events past what the home has, read on from the last one
   * sent, up to `room` bytes; none when the outbox could not be read, which
   * is read again a second later.
   */
  private readPage(held: OutboxTask, room: number): Page | undefined {
    const after = Math.max(held.through, held.state.kept);
    const page: Page = { records: [], places: [], bytes: 0 };
    try {
      this.options.tasks.scanOutbox(
        held.task,
        (record, place) => {
          if (record.seq <= after) return true;
          if (record.seq > held.synced) return false;
          const size = place.end - place.start;
          // The first event always goes, so one larger than the room is never
          // stuck: the requests together carry at most one event past the budget.
          if (page.records.length > 0 && page.bytes + size > room) return false;
          page.records.push(record);
          page.places.push(place);
          page.bytes += size;
          return page.records.length < PLACED_EVENTS_MAX_PER_REQUEST;
        },
        held.replayed && held.replayed.seq <= after ? held.replayed : undefined,
      );
      return page;
    } catch (error) {
      // Its events wait on disk, as after a failed write (`OutboxWriter`):
      // read again once, however often the task is pumped meanwhile.
      // i18n-exempt: a line in this computer's own log, read in English like its others
      this.host.log(`could not read ${held.task}'s events: ${messageOf(error)}`);
      this.rereads.add(held);
      setTimeout(() => {
        this.rereads.delete(held);
        this.pump(held);
      }, OUTBOX_RETRY_MS).unref();
      return undefined;
    }
  }

  /**
   * The home refused the events of a conversation it closed here for good,
   * and it takes no event of a task it closed: they go, from memory and from
   * the outbox, so no welcome or later start sends them again (INF-2080).
   * A refusal of an open conversation's events may pass, so those wait.
   */
  private letGoOfEvents(held: OutboxTask): void {
    if (held.removed) return;
    held.outbox = [];
    held.unwritten = [];
    // Nothing of it is left to wait for, after a welcome or a restart too:
    // a save waits on every event past `kept` (INF-11578).
    held.state = { ...held.state, kept: held.state.seq };
    held.through = held.state.seq;
    try {
      // After every event already asked of the writer, and nothing newer is.
      this.options.tasks.trim(held.task, held.state.seq, false);
      this.options.tasks.saveState(held.task, held.state);
    } catch (error) {
      this.host.log(`could not let go of ${held.task}'s refused events: ${messageOf(error)}`);
    }
  }

  /** Resolves once the home has every event written before now, or refused them. */
  flushed(held: OutboxTask, signal?: AbortSignal): Promise<void> {
    const seq = held.state.seq;
    if (held.through >= seq || held.refused) return Promise.resolve();
    if (this.host.stopped()) return Promise.reject(new HomeLinkStoppedError(false));
    return new Promise((resolve, reject) => {
      const abort = () => {
        held.flushes = held.flushes.filter((entry) => entry !== flush);
        reject(signal?.reason);
      };
      const flush = {
        seq,
        resolve: () => {
          signal?.removeEventListener("abort", abort);
          resolve();
        },
        reject: (error: Error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      };
      signal?.addEventListener("abort", abort, { once: true });
      held.flushes.push(flush);
      this.pump(held);
    });
  }

  private settleFlushes(held: OutboxTask): void {
    const waiting = held.flushes;
    held.flushes = [];
    for (const flush of waiting) {
      if (held.refused || held.through >= flush.seq) flush.resolve();
      else held.flushes.push(flush);
    }
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
