import { setImmediate as nextTurn } from "node:timers/promises";
import { type SessionStep, SessionStepper } from "../storage/sessionReader";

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

/** How much of a record one step reads before the event loop turns: a few milliseconds of parsing. */
const STEP_BYTES = 512 * 1024;

/**
 * One session's record read as it grows, a bounded step at a time, for the
 * responses in it that asked for calls. The numbers belong to the session,
 * not to what its record holds now: a record written again on another inode
 * or shorter (`SessionStepper`) is read from its start into the same
 * numbers, so a response it lost keeps its number unused and a new one takes
 * the next. One written again in place at the size it had is not read
 * again, and a call only in its rewritten part names no response. A record
 * at another path, the session going on under a new id, numbers from 1.
 */
export class RecordResponses {
  private place: { path: string; stepper: SessionStepper; numbers: ResponseNumbers } | undefined;

  /**
   * The response in the record at `path` that asked for the call `callId`,
   * read a step at a time until the record gives it or ends, or `over` says
   * the reader waits no longer; undefined unless the record gave it.
   */
  async of(
    path: string,
    callId: string,
    over: () => boolean = () => false,
  ): Promise<HookResponse | undefined> {
    if (this.place?.path !== path) {
      this.place = { path, stepper: new SessionStepper(path), numbers: new ResponseNumbers() };
    }
    const { stepper, numbers } = this.place;
    for (;;) {
      const found = numbers.of(callId);
      if (found || over()) return found;
      const step = stepper.next(STEP_BYTES);
      numbers.add(step.entries);
      if (!step.more) return numbers.of(callId);
      await nextTurn();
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
