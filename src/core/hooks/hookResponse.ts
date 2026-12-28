import { type ReadPart, SessionLinesThread } from "../storage/sessionLinesThread";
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

/** A response that asked for calls, as numbering needs it: its entry's id and its calls' ids. */
type Asked = { id: string; calls: string[] };

/**
 * The responses among `entries` that asked for calls, in order. A response
 * is one entry of the record in Pi's shape, where `SessionStepper` gives a
 * Claude message's several lines as one, or as later entries `joined` under
 * its id.
 */
function askedIn(entries: SessionStep["entries"]): Asked[] {
  return entries.flatMap((entry) => {
    const message = entry.message as { role?: unknown; content?: unknown } | undefined;
    if (entry.type !== "message" || message?.role !== "assistant") return [];
    if (typeof entry.id !== "string" || !Array.isArray(message.content)) return [];
    const calls = message.content.flatMap((part: { type?: unknown; id?: unknown } | null) =>
      part?.type === "toolCall" && typeof part.id === "string" ? [part.id] : [],
    );
    return calls.length > 0 ? [{ id: entry.id, calls }] : [];
  });
}

/**
 * A session's responses that asked for calls, numbered in the order they
 * are added. A call keeps the response it was first added with, and a
 * response takes a number only for a call not added before, so a record
 * read again from its start numbers nothing twice.
 */
class ResponseNumbers {
  private count = 0;
  private readonly numbered = new Map<string, HookResponse>();
  private readonly calls = new Map<string, HookResponse>();

  add(asked: readonly Asked[]): void {
    for (const { id, calls } of asked) {
      const fresh = calls.filter((call) => !this.calls.has(call));
      if (fresh.length === 0) continue;
      let response = this.numbered.get(id);
      if (!response) {
        this.count += 1;
        response = { id, index: this.count };
        this.numbered.set(id, response);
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

/**
 * What one turn on the lines thread did: read a step, confirmed the record
 * before or at its end, or found it changed and started it over.
 */
type Turn = "read" | "confirmed" | "ended" | "changed";

type Place = {
  path: string;
  stepper: SessionStepper;
  numbers: ResponseNumbers;
  /** The responses read since the record was last confirmed, numbered once it is. */
  waiting: Asked[];
  /** The parts of the record read since its start, to confirm it still holds them. */
  parts: ReadPart[];
  /** Whether the last step found no more lines to take. */
  ended: boolean;
  /** The turn on the lines thread every reader of the record waits on: one at a time. */
  turn?: Promise<Turn>;
};

/**
 * One session's record read as it grows, a bounded step at a time on a
 * thread of its own (`SessionLinesThread`), for the responses in it that
 * asked for calls. The numbers belong to the session, not to what its
 * record holds now, and come only from a record confirmed whole: before a
 * response read takes a number, and when a call is not in the record by
 * its end, the thread confirms that the record still holds every part read
 * since its start. One that does not, written again as another file or in
 * place, however much of it stayed, is read from its start into the same
 * numbers, so a response it lost keeps its number unused and the new ones
 * take the next in their order. A record at another path, the session
 * going on under a new id, numbers from 1.
 */
export class RecordResponses {
  private place: Place | undefined;

  /**
   * The response in the record at `path` that asked for the call `callId`,
   * read a step at a time until the record gives it or ends; undefined
   * unless the record gave it before `over` said the reader waits no
   * longer, which a reader waiting on the thread asks every `OVER_LOOK_MS`.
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
        waiting: [],
        parts: [],
        ended: false,
      };
    }
    const place = this.place;
    for (;;) {
      if (over()) return undefined;
      const found = place.numbers.of(callId);
      if (found) return found;
      const waits = place.waiting.some(({ calls }) => calls.includes(callId));
      place.turn ??= (waits || place.ended ? confirm(place) : step(place)).finally(() => {
        place.turn = undefined;
      });
      if ((await within(place.turn, over)) === "ended" && !over()) return place.numbers.of(callId);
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

/** Reads `place`'s record from its start again with `stepper`, nothing read before it kept. */
function startOver(place: Place, stepper: SessionStepper): void {
  place.stepper = stepper;
  place.waiting = [];
  place.parts = [];
  place.ended = false;
}

/**
 * One step of `place`'s record on the lines thread, its responses kept to
 * be numbered. A read the thread fails ends the step as the record's end
 * would, and the next read asks a new thread.
 */
async function step(place: Place): Promise<Turn> {
  const { stepper } = place;
  const look = stepper.look();
  if (look.restarted) startOver(place, stepper);
  const from = stepper.offset;
  const read =
    look.file !== null && look.file.size > from
      ? await LINES.lines(place.path, from, STEP_BYTES).catch(() => null)
      : null;
  const taken = stepper.join(look, read);
  if (read && read.through > from) place.parts.push({ to: read.through, digest: read.digest });
  place.waiting.push(...askedIn(taken.entries));
  place.ended = !taken.more;
  return "read";
}

/**
 * Confirms on the lines thread that `place`'s record still holds every part
 * read, and numbers the responses waiting; starts the record over when it
 * does not. A record the thread cannot open, or a look the thread fails,
 * confirms nothing and ends the read as the record's end would.
 */
async function confirm(place: Place): Promise<Turn> {
  const { parts, ended } = place;
  const digest = await LINES.same(place.path, parts).catch(() => null);
  if (digest === false) {
    startOver(place, new SessionStepper(place.path));
    return "changed";
  }
  place.ended = false;
  if (digest === null) return "ended";
  place.numbers.add(place.waiting);
  place.waiting = [];
  const last = parts.at(-1);
  place.parts = last ? [{ to: last.to, digest }] : [];
  return ended ? "ended" : "confirmed";
}
