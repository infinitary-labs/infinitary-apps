import type { CacheLifetime, FmEvent, FmModelUsage, FmUsage } from "@shared/events";

/** The only fields kept from a local Claude cost report; no content or identity metadata. */
export type ClaudeCallCost = {
  requestId: string;
  model: string;
  cost: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
};

const COUNTS = ["input", "output", "cacheRead", "cacheWrite", "cost", "reasoning"] as const;

/**
 * The lifetime one reply's cache write asked for, from its usage's
 * `cache_creation` split; undefined when it wrote nothing or named no split.
 * Any five-minute share counts as five minutes: the conversation's tail then
 * ends with it, whatever the hour kept before it.
 */
export function cacheWriteLifetime(usage: unknown): CacheLifetime | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const split = (usage as { cache_creation?: unknown }).cache_creation;
  if (!split || typeof split !== "object") return undefined;
  const { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: hour } = split as Record<
    string,
    unknown
  >;
  if (typeof short === "number" && short > 0) return "5m";
  if (typeof hour === "number" && hour > 0) return "1h";
  return undefined;
}

/** What a request held, from its reply's opening usage: fresh, cache-written and cache-read input. */
export function requestTokens(usage: unknown): number {
  const counts = (usage ?? {}) as Record<string, unknown>;
  return ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]
    .map((name) => counts[name])
    .reduce<number>((sum, count) => sum + (typeof count === "number" ? count : 0), 0);
}

/**
 * Approved local-cost direction: a provider request ID joins the client's
 * streamed call to its price. A result settles that turn's IDs, so late
 * exports cannot charge the result again. Unidentified calls keep the
 * existing result-only accounting rather than being matched by amounts,
 * timestamps, model-name guesses or the order batches happen to arrive.
 */
export class ClaudeCallUsage {
  private readonly requests = new Map<string, string>();
  private readonly waiting = new Map<string, ClaudeCallCost>();
  private readonly charged = new Set<string>();
  private readonly live = new Map<string, FmModelUsage>();
  private readonly queued: { part: FmModelUsage; own: boolean }[] = [];
  /** The running turn's own requests, a subagent's never among them. */
  private readonly own = new Set<string>();
  /**
   * The running turn until the record that takes its mark (`FmUsage.opensTurn`), with what
   * its first request said and every model its own requests may be booked
   * under: the one each reply names and the one the session says answers,
   * since a gateway can answer under a name of its own.
   */
  private opening:
    | {
        jobEnded: () => boolean;
        /** The turn has its first record: only a job's end opens it again. */
        again?: true;
        asked?: { models: Set<string>; jobEnded: boolean };
      }
    | undefined;
  /** While a turn runs: whether a job ended that the client has still to tell its model. */
  private endUntold: (() => boolean) | undefined;
  private readonly streams = new Map<
    string,
    {
      id: string;
      model: string;
      requestId?: string;
      unsupported: boolean;
    }
  >();

  /**
   * The lifetime of the main conversation's newest cache write, kept across
   * turns: a request that wrote nothing reads entries at the lifetime they
   * were written with. A subagent's own requests never set it.
   */
  private lifetime: CacheLifetime | undefined;

  constructor(
    private readonly emit: (usage: FmUsage) => void,
    private readonly modelId: (model: string) => string = (model) => model,
  ) {}

  /**
   * A turn of the session began: its own first record opens it. `endUntold`
   * is asked as a request starts, which is when the client hands its model
   * every job end so far. It names what began a turn the client began by
   * itself, never one a prompt began.
   */
  turnBegan(endUntold: () => boolean, byClient: boolean): void {
    this.turnOver();
    this.endUntold = endUntold;
    this.opening = { jobEnded: byClient ? endUntold : () => false };
  }

  /**
   * The model gave its answer and the turn is not over: newer clients
   * (2.1.346 and 2.1.358, not the SDK's 2.1.234) keep running while a
   * background subagent does, and its end makes them ask the model again by
   * themselves. The record of that opens as a job's end does.
   */
  private answered(): void {
    const { endUntold, opening } = this;
    if (!endUntold || (opening && !opening.asked)) return;
    const unrecorded = opening?.asked?.jobEnded;
    this.opening = opening
      ? { jobEnded: () => endUntold() || unrecorded === true }
      : { jobEnded: endUntold, again: true };
  }

  /** The turn is over: whatever is still recorded of it opens no later turn. */
  turnOver(): void {
    this.opening = undefined;
    this.endUntold = undefined;
    this.own.clear();
    for (const queued of this.queued) queued.own = false;
  }

  /** The turn's own conversation asked its model. */
  private asked(...models: unknown[]): void {
    if (!this.opening) return;
    this.opening.asked ??= { models: new Set(), jobEnded: this.opening.jobEnded() };
    if (this.opening.again && !this.opening.asked.jobEnded) {
      this.opening = undefined;
      return;
    }
    for (const model of models)
      if (typeof model === "string") this.opening.asked.models.add(this.modelId(model));
  }

  /** The mark of the turn's first record, or of the first since a job's end made it go on, given once each. */
  private opens(): Pick<FmUsage, "opensTurn"> {
    const asked = this.opening?.asked;
    if (!asked) return {};
    this.opening = undefined;
    return { opensTurn: asked.jobEnded ? { jobEnded: true } : {} };
  }

  /** Join only completed streamed calls; auxiliary calls without an ID stay result-only. */
  observe(message: unknown, mainModel: string | undefined): void {
    const row = message as {
      type?: string;
      error?: unknown;
      request_id?: unknown;
      parent_tool_use_id?: unknown;
      message?: { id?: unknown; model?: unknown; usage?: unknown };
      event?: {
        type?: string;
        message?: { id?: unknown; model?: unknown; usage?: unknown };
        usage?: { iterations?: unknown };
      };
    } | null;
    if (!row) return;
    const scope = typeof row.parent_tool_use_id === "string" ? row.parent_tool_use_id : "";
    if (row.type === "stream_event" && row.event?.type === "message_start") {
      // A price is not a turn boundary. Only the next main request can
      // flush its predecessor without cutting live text or open tools.
      if (scope === "") for (const usage of this.drain()) this.emit(usage);
      const body = row.event.message;
      if (scope === "") this.asked(body?.model, mainModel);
      if (scope === "") this.lifetime = cacheWriteLifetime(body?.usage) ?? this.lifetime;
      if (typeof body?.id === "string" && typeof body.model === "string")
        this.streams.set(scope, {
          id: body.id,
          model: this.modelId(body.model),
          unsupported: false,
        });
    }
    // Every reply of the main conversation says what it wrote, streamed or not.
    if (row.type === "assistant" && scope === "") {
      this.lifetime = cacheWriteLifetime(row.message?.usage) ?? this.lifetime;
      if (!row.error) this.asked(row.message?.model, mainModel);
    }
    const stream = this.streams.get(scope);
    if (!stream) return;
    if (row.type === "assistant" && row.message?.id === stream.id) {
      if (row.error) stream.unsupported = true;
      if (typeof row.request_id === "string") stream.requestId = row.request_id;
    }
    // Advisor iterations have their own model shares in final modelUsage;
    // a request's single exported price cannot split those shares safely.
    if (
      row.event?.type === "message_delta" &&
      Array.isArray(row.event.usage?.iterations) &&
      row.event.usage.iterations.length > 0
    )
      stream.unsupported = true;
    if (row.type === "stream_event" && row.event?.type === "message_stop") {
      this.streams.delete(scope);
      if (
        !stream.unsupported &&
        stream.requestId &&
        (scope !== "" || mainModel === undefined || stream.model === this.modelId(mainModel))
      ) {
        if (scope === "") this.own.add(stream.requestId);
        this.request(stream.requestId, stream.model);
      }
    }
  }

  request(requestId: string, model: string): void {
    if (this.charged.has(requestId)) return;
    this.requests.set(requestId, model);
    const report = this.waiting.get(requestId);
    if (report) this.report(report);
  }

  report(report: ClaudeCallCost): void {
    if (this.charged.has(report.requestId)) return;
    const model = this.requests.get(report.requestId);
    if (!model) {
      this.waiting.set(report.requestId, report);
      return;
    }
    if (model !== report.model) return;
    this.waiting.delete(report.requestId);
    this.charged.add(report.requestId);
    const part: FmModelUsage = { model, costSource: "claude" };
    for (const field of COUNTS) {
      const value = report[field];
      if (value !== undefined) part[field] = value;
    }
    this.queued.push({ part, own: this.own.has(report.requestId) });
  }

  private drain(): FmUsage[] {
    return this.queued.splice(0).map(({ part, own }) => {
      const sum = this.live.get(part.model) ?? { model: part.model, costSource: "claude" };
      for (const field of COUNTS) {
        if (part[field] !== undefined) sum[field] = (sum[field] ?? 0) + part[field];
      }
      this.live.set(part.model, sum);
      const { model: _model, ...counts } = part;
      return {
        ...counts,
        models: [part],
        ...(own ? this.opens() : {}),
        ...this.lifetimeFact(),
      };
    });
  }

  private lifetimeFact(): Pick<FmUsage, "cacheLifetime"> {
    return this.lifetime ? { cacheLifetime: this.lifetime } : {};
  }

  /**
   * A turn none of whose own requests was priced on its own is opened by its
   * result, whose record of the turn's own model goes first, since a
   * record's first row keeps the mark (`UsageStore.record`). A result that
   * names only other models holds a subagent's share alone and opens nothing.
   */
  private opened(usage: FmUsage): FmUsage {
    const own = this.opening?.asked?.models;
    const main = usage.models?.find((part) => own?.has(this.modelId(part.model)));
    if (own?.size && usage.models && !main) return usage;
    const mark = this.opens();
    if (!mark.opensTurn) return usage;
    return {
      ...usage,
      ...(main && usage.models
        ? { models: [main, ...usage.models.filter((part) => part !== main)] }
        : {}),
      ...mark,
    };
  }

  /** Consume the ordinary turn delta, charging only what local reports did not already record. */
  settle(events: FmEvent[], cumulative?: ReadonlyMap<string, { costUsd?: number }>): FmEvent[] {
    const end = events.find((event) => event.type === "turn_end");
    // Return result-boundary charges to the caller, rather than emitting
    // them during normalization: a failed result must announce its failure
    // before any turn_end reaches the first mate's runaway guard.
    const queued: FmEvent[] = end
      ? this.drain().map((usage) => ({ type: "turn_end", taskId: end.taskId, usage }))
      : [];
    const settled = events.map((event): FmEvent => {
      if (event.type !== "turn_end" || !event.usage) return event;
      if (!event.usage.models || this.live.size === 0)
        return { ...event, usage: this.opened({ ...event.usage, ...this.lifetimeFact() }) };
      const parts = event.usage.models
        .map((part) => {
          const live = this.live.get(this.modelId(part.model));
          if (!live) return part;
          const remainder = { ...part };
          for (const field of COUNTS) {
            if (part[field] === undefined) continue;
            const consumed = Math.min(part[field], live[field] ?? 0);
            const difference = part[field] - consumed;
            const scale = Math.max(
              1,
              Math.abs(part[field]),
              Math.abs(live[field] ?? 0),
              field === "cost" ? Math.abs(cumulative?.get(part.model)?.costUsd ?? 0) : 0,
            );
            live[field] = (live[field] ?? 0) - consumed;
            // A result delta subtracts two cumulative client counters. Its
            // cancellation error is scaled to those counters and the number
            // of matched additions, not just this call's small delta.
            remainder[field] =
              Math.abs(difference) <= Number.EPSILON * scale * (this.charged.size + 1)
                ? 0
                : Math.max(0, difference);
          }
          return remainder;
        })
        .filter((part) => COUNTS.some((field) => (part[field] ?? 0) > 0));
      const { usage: _usage, ...end } = event;
      if (parts.length === 0) return end;
      const usage: FmUsage = { models: parts };
      for (const part of parts)
        for (const field of COUNTS) {
          if (part[field] !== undefined) usage[field] = (usage[field] ?? 0) + part[field];
        }
      if (usage.cost !== undefined) usage.costSource = "claude";
      return { ...end, usage: this.opened({ ...usage, ...this.lifetimeFact() }) };
    });
    this.streams.clear();
    this.requests.clear();
    this.waiting.clear();
    this.charged.clear();
    this.live.clear();
    this.queued.length = 0;
    this.own.clear();
    this.answered();
    return [...queued, ...settled];
  }
}
