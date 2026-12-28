import { SessionLinesThread } from "../storage/sessionLinesThread";
import { type SessionStep, SessionStepper } from "../storage/sessionStepper";

/**
 * The model response that asked for a call, as an after-call hook reads it
 * in `infinitary_response` (docs/hooks.md, "The wire"): `id` names the
 * response in the record at `transcript_path`, and `index` numbers the
 * session's responses that asked for calls, in the order its record gave
 * them.
 */
export type HookResponse = { readonly id: string; readonly index: number };

/** The crewmate's record as its hooks read it at a call: `transcript_path`, and after a call `infinitary_response`. */
export type HookRecord = { path?: string; askedBy?: HookResponse };

/**
 * A session's responses that asked for calls, numbered in the order its
 * record gives them. A response is one entry of the record in Pi's shape,
 * where `SessionStepper` gives a Claude message's several lines as one, or
 * as later entries `joined` under its id. A call keeps the response it was
 * first given with, and a response takes a number only for a call not given
 * before, so a record read again from its start numbers nothing twice.
 */
class ResponseNumbers {
  private count = 0;
  private readonly numbered = new Map<string, HookResponse>();
  private readonly calls = new Map<string, HookResponse>();

  add(entries: SessionStep["entries"]): void {
    for (const entry of entries) {
      const message = entry.message as { role?: unknown; content?: unknown } | undefined;
      if (entry.type !== "message" || message?.role !== "assistant") continue;
      if (typeof entry.id !== "string" || !Array.isArray(message.content)) continue;
      const fresh = message.content.flatMap((part: { type?: unknown; id?: unknown } | null) =>
        part?.type === "toolCall" && typeof part.id === "string" && !this.calls.has(part.id)
          ? [part.id]
          : [],
      );
      if (fresh.length === 0) continue;
      let response = this.numbered.get(entry.id);
      if (!response) {
        this.count += 1;
        response = { id: entry.id, index: this.count };
        this.numbered.set(entry.id, response);
      }
      for (const call of fresh) this.calls.set(call, response);
    }
  }

  of(callId: string): HookResponse | undefined {
    return this.calls.get(callId);
  }
}

/** How much of a record one read on the lines thread takes, past a line longer than this. */
const STEP_BYTES = 512 * 1024;

/** How often a reader waiting on the lines thread asks whether it waits any longer. */
export const OVER_LOOK_MS = 10;

/** The thread every record's lines are read on, kept for the next read. */
const LINES = new SessionLinesThread();

/**
 * What `work` settles to, or undefined once `over` says the reader waits no
 * longer, looked at every `OVER_LOOK_MS`; work it stops waiting for goes on.
 */
function within<T>(work: Promise<T>, over: () => boolean): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (over()) resolve(undefined);
      else timer = setTimeout(look, OVER_LOOK_MS);
    };
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
    look();
  });
}

type Place = {
  path: string;
  stepper: SessionStepper;
  numbers: ResponseNumbers;
  /** The step on the lines thread every reader of the record waits on: one at a time. */
  stepping?: Promise<boolean>;
  /** The calls already looked for in what was read, each once. */
  lookedFor: Set<string>;
};

/**
 * One session's record read as it grows, a bounded step at a time on a
 * thread of its own (`SessionLinesThread`), for the responses in it that
 * asked for calls. The numbers belong to the session, not to what its
 * record holds now: a record written again, as another file or in place
 * (`SessionStepper`), is read from its start into the same numbers, so a
 * response it lost keeps its number unused and a new one takes the next.
 * A call the record does not give by its end, whose id the record holds in
 * what was read, shows a record written again unseen, and is read again
 * from its start the same way. A record at another path, the session going
 * on under a new id, numbers from 1.
 */
export class RecordResponses {
  private place: Place | undefined;

  /**
   * The response in the record at `path` that asked for the call `callId`,
   * read a step at a time until the record gives it or ends; undefined
   * unless the record gave it before `over` said the reader waits no
   * longer, which a reader waiting on a step asks every `OVER_LOOK_MS`.
   */
  async of(
    path: string,
    callId: string,
    over: () => boolean = () => false,
  ): Promise<HookResponse | undefined> {
    if (this.place?.path !== path) {
      this.place = {
        path,
        stepper: new SessionStepper(path),
        numbers: new ResponseNumbers(),
        lookedFor: new Set(),
      };
    }
    const place = this.place;
    for (;;) {
      if (over()) return undefined;
      const found = place.numbers.of(callId);
      if (found) return found;
      place.stepping ??= step(place).finally(() => {
        place.stepping = undefined;
      });
      const more = await within(place.stepping, over);
      if (more !== false || place.numbers.of(callId)) continue;
      if (place.lookedFor.has(callId)) return undefined;
      const { stepper } = place;
      // A look the thread fails finds nothing, as a read it fails does (`step`).
      const looking = LINES.holds(path, stepper.offset, JSON.stringify(callId)).catch(() => false);
      const held = await within(looking, over);
      if (held === undefined) continue;
      place.lookedFor.add(callId);
      if (!held) return undefined;
      if (place.stepper === stepper) place.stepper = new SessionStepper(path);
    }
  }

  /**
   * The record at `path` as a hook reads it, naming the response that asked
   * for `callId` once the record holds the call, read no longer than the
   * call runs.
   */
  async record(
    path: string | undefined,
    callId?: string,
    signal?: AbortSignal,
  ): Promise<HookRecord> {
    if (!path) return {};
    const askedBy = callId
      ? await this.of(path, callId, () => signal?.aborted === true)
      : undefined;
    return askedBy ? { path, askedBy } : { path };
  }
}

/**
 * One step of `place`'s record on the lines thread, its responses numbered;
 * true when lines are still to be taken. A read the thread fails ends the
 * step as the record's end would, and the next step asks a new thread.
 */
async function step(place: Place): Promise<boolean> {
  const { stepper } = place;
  const look = stepper.look();
  const unread = look.file !== null && look.file.size > stepper.offset;
  const read = unread
    ? await LINES.lines(place.path, stepper.offset, STEP_BYTES).catch(() => null)
    : null;
  const taken = stepper.join(look, read);
  place.numbers.add(taken.entries);
  return taken.more;
}
