import { setImmediate as nextTurn } from "node:timers/promises";
import { type SessionFold, SessionPlaces } from "../storage/sessionPlaces";
import type { SessionStep } from "../storage/sessionReader";

/**
 * The model response that asked for a call, as an after-call hook reads it
 * in `infinitary_response` (docs/hooks.md, "The wire"): `id` names the
 * response in the record at `transcript_path`, and `index` numbers the
 * record's responses that asked for calls, from its start.
 */
export type HookResponse = { readonly id: string; readonly index: number };

/** The crewmate's record as its hooks read it at a call: `transcript_path`, and after a call `infinitary_response`. */
export type HookRecord = { path?: string; askedBy?: HookResponse };

/**
 * A record's responses that asked for calls, numbered in the order it holds
 * them. A response is one entry of the record in Pi's shape, where
 * `SessionStepper` gives a Claude message's several lines as one, or as
 * later entries `joined` under its id: a response numbered once keeps its
 * number, and every call it asked for takes that response.
 */
class ResponseFold implements SessionFold {
  private count = 0;
  private readonly numbered = new Map<string, HookResponse>();
  private readonly calls = new Map<string, HookResponse>();

  add(entries: SessionStep["entries"]): this {
    for (const entry of entries) {
      const message = entry.message as { role?: unknown; content?: unknown } | undefined;
      if (entry.type !== "message" || message?.role !== "assistant") continue;
      if (typeof entry.id !== "string" || !Array.isArray(message.content)) continue;
      const calls = message.content.flatMap((part: { type?: unknown; id?: unknown } | null) =>
        part?.type === "toolCall" && typeof part.id === "string" ? [part.id] : [],
      );
      if (calls.length === 0) continue;
      let response = this.numbered.get(entry.id);
      if (!response) {
        this.count += 1;
        response = { id: entry.id, index: this.count };
        this.numbered.set(entry.id, response);
      }
      for (const call of calls) if (!this.calls.has(call)) this.calls.set(call, response);
    }
    return this;
  }

  of(callId: string): HookResponse | undefined {
    return this.calls.get(callId);
  }
}

/** How much of a record one step reads before the event loop turns: a few milliseconds of parsing. */
const STEP_BYTES = 512 * 1024;

/**
 * One session's record read as it grows, a bounded step at a time, for the
 * responses in it that asked for calls. It keeps one place: a record written
 * again, or one at another path when the session goes on under a new id, is
 * numbered from its start, which gives a record that only grew each response
 * the number it had.
 */
export class RecordResponses {
  private readonly places = new SessionPlaces(() => new ResponseFold(), 1);

  /**
   * The response in the record at `path` that asked for the call `callId`,
   * read up to the record's end; undefined while the record holds no such
   * call or cannot be read.
   */
  async of(path: string, callId: string): Promise<HookResponse | undefined> {
    for (;;) {
      const { fold, more } = this.places.step(path, STEP_BYTES);
      if (!more) return fold.of(callId);
      await nextTurn();
    }
  }

  /** The record at `path` as a hook reads it, naming the response that asked for `callId` once the record holds the call. */
  async record(path: string | undefined, callId?: string): Promise<HookRecord> {
    if (!path) return {};
    const askedBy = callId ? await this.of(path, callId) : undefined;
    return askedBy ? { path, askedBy } : { path };
  }
}
