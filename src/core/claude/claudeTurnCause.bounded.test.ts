import type { FmEvent, FmUsage } from "@shared/events";
import { expect, it } from "vitest";
import { wakeTakenBy } from "../orchestrator/wakes";
import { ClaudeCallUsage } from "./claudeCallUsage";

/**
 * A bounded check of the rule in docs/usage.md, "What woke it": what woke a
 * Claude turn is recorded once, on the first record of that turn's own
 * conversation, never on a subagent's record or another turn's, in whatever
 * order the client's cost reports arrive.
 *
 * It runs every order of up to `STEPS` events after a first turn began
 * through the real accounting and the host's real rule. Each request counts a
 * distinct power of two as its input, so a record's input says which requests
 * it covers; the expected cause is worked out from that alone.
 *
 * Fixture: the messages are the client's own frames in the shape
 * `claudeCallUsage.test.ts` holds, captured from the boxed real client.
 */

const STEPS = 8;
const MAIN = "claude-opus-5-5";

/**
 * `host`: the host's turn begins; `session`: the client takes it; `own` and
 * `sub`: a request of the turn or of a background subagent completes;
 * `bare`: one of the turn completes and leaves no usage anywhere;
 * `first` and `last`: the oldest or newest cost report still out arrives;
 * `result`: the client's result; `over`: the turn is over, cut when its
 * requests had no result yet.
 */
const EVENTS = [
  "host",
  "session",
  "own",
  "bare",
  "sub",
  "first",
  "last",
  "result",
  "over",
] as const;
type Event = (typeof EVENTS)[number];
type Request = { id: string; bit: number; model: string; turn?: number };

class World {
  private readonly records: { bits: number; cause: string | undefined; running?: number }[] = [];
  private calls = this.newCalls();
  private wokenBy: string | undefined;
  private turn = 0;
  private stage: "idle" | "hosted" | "running" = "idle";
  private cut = false;
  private bits = 1;
  private unsettled: Request[] = [];
  private unreported: Request[] = [];

  constructor(
    private readonly subModel: string,
    /** What the turn's own replies are named; the client books them under `MAIN`. */
    private readonly replyModel: string,
  ) {}

  private newCalls(): ClaudeCallUsage {
    return new ClaudeCallUsage((usage) => this.record(usage));
  }

  /** As `CrewServing.recordUsage` and the first mate's own recorder do. */
  private record(usage: FmUsage): void {
    const cause = wakeTakenBy(usage, this.wokenBy);
    if (cause !== undefined) this.wokenBy = undefined;
    this.records.push({
      bits: (usage.models ?? []).reduce((sum, part) => sum + (part.input ?? 0), 0),
      cause,
      ...(this.stage === "running" ? { running: this.turn } : {}),
    });
  }

  can(event: Event): boolean {
    switch (event) {
      case "host":
        return this.stage === "idle";
      case "session":
        return this.stage === "hosted";
      case "own":
      case "over":
        return this.stage === "running";
      case "bare":
        // A result cannot tell a subagent's share on the turn's own model from the turn's.
        return this.stage === "running" && this.subModel !== MAIN;
      case "first":
        return this.unreported.length > 0;
      case "last":
        return this.unreported.length > 1;
      case "result":
        return this.unsettled.length > 0;
      case "sub":
        return this.turn > 0;
    }
  }

  apply(event: Event): void {
    switch (event) {
      case "host":
        this.turn += 1;
        this.stage = "hosted";
        this.wokenBy = this.startedByJob(this.turn) ? undefined : `cause-${this.turn}`;
        return;
      case "session": {
        // A turn cut with no result had its client stopped; the next has its own.
        if (this.cut) {
          this.calls = this.newCalls();
          this.unsettled = [];
          this.unreported = [];
          this.cut = false;
        }
        this.stage = "running";
        const byJob = this.startedByJob(this.turn);
        this.calls.turnBegan(() => byJob);
        return;
      }
      case "own":
        this.request({ model: MAIN, turn: this.turn });
        return;
      case "bare":
        this.send({ id: "req-bare", model: MAIN, turn: this.turn });
        return;
      case "sub":
        this.request({ model: this.subModel });
        return;
      case "first":
        this.report(this.unreported.shift());
        return;
      case "last":
        this.report(this.unreported.pop());
        return;
      case "result":
        this.result();
        return;
      case "over":
        this.cut = this.unsettled.some((request) => request.turn === this.turn);
        this.calls.turnOver();
        this.stage = "idle";
    }
  }

  /** Every other turn is one the client begins by itself as its job ends. */
  private startedByJob(turn: number): boolean {
    return turn % 2 === 0;
  }

  private request(made: Pick<Request, "model" | "turn">): void {
    const request = { ...made, id: `req-${this.bits}`, bit: this.bits };
    this.bits *= 2;
    this.send(request);
    this.unsettled.push(request);
    this.unreported.push(request);
  }

  /** One request's frames, as the client streams them. */
  private send(request: Pick<Request, "id" | "model" | "turn">): void {
    const scope = request.turn === undefined ? { parent_tool_use_id: "toolu_sub" } : {};
    const model = request.turn === undefined ? request.model : this.replyModel;
    const message = { id: request.id, model };
    this.calls.observe(
      { type: "stream_event", event: { type: "message_start", message }, ...scope },
      MAIN,
    );
    this.calls.observe({ type: "assistant", request_id: request.id, message, ...scope }, MAIN);
    this.calls.observe({ type: "stream_event", event: { type: "message_stop" }, ...scope }, MAIN);
  }

  private report(request: Request | undefined): void {
    if (!request) return;
    this.calls.report({ requestId: request.id, model: request.model, input: request.bit, cost: 1 });
  }

  private result(): void {
    const models = new Map<string, { input: number; cost: number }>();
    for (const { model, bit } of this.unsettled) {
      const part = models.get(model) ?? { input: 0, cost: 0 };
      models.set(model, { input: part.input + bit, cost: part.cost + 1 });
    }
    this.unsettled = [];
    const ended: FmEvent[] = [
      {
        type: "turn_end",
        taskId: "task",
        // The client names its models in no promised order: the subagent's first here.
        usage: { models: [...models].reverse().map(([model, part]) => ({ model, ...part })) },
      },
    ];
    for (const event of this.calls.settle(ended))
      if (event.type === "turn_end" && event.usage) this.record(event.usage);
  }

  /**
   * The rule, from which requests each record covers and which turn ran as it
   * was recorded. Answers how many turns a record opened.
   */
  check(own: ReadonlyMap<number, number>, trace: () => string): number {
    const opened = new Set<number>();
    for (const { bits, cause, running } of this.records) {
      const opens =
        running !== undefined && !opened.has(running) && (bits & (own.get(running) ?? 0)) !== 0;
      if (opens) opened.add(running);
      const expected = !opens
        ? undefined
        : this.startedByJob(running)
          ? "job-exit"
          : `cause-${running}`;
      if (cause !== expected) expect.fail(`${trace()}: ${bits} got ${cause}, not ${expected}`);
    }
    return opened.size;
  }

  get nextBit(): number {
    return this.bits;
  }

  get current(): number {
    return this.turn;
  }
}

/** The first two events of every order: nothing else can happen before them. */
const BEGUN = ["host", "session"] as const satisfies readonly Event[];

function run(subModel: string, replyModel: string): { orders: number; opened: number } {
  let orders = 0;
  let opened = 0;
  const walk = (events: readonly Event[]) => {
    const world = new World(subModel, replyModel);
    const own = new Map<number, number>();
    for (const event of events) {
      if (event === "own") own.set(world.current, (own.get(world.current) ?? 0) | world.nextBit);
      world.apply(event);
    }
    // A whole order's check covers each of its beginnings.
    if (events.length === BEGUN.length + STEPS) {
      orders += 1;
      if (world.check(own, () => events.join(" ")) > 1) opened += 1;
      return;
    }
    for (const event of EVENTS) if (world.can(event)) walk([...events, event]);
  };
  walk(BEGUN);
  return { orders, opened };
}

it.each([
  ["subagents on a model of their own", "claude-haiku-4-5", MAIN],
  ["subagents on the turn's own model", MAIN, MAIN],
  ["replies a gateway names its own way", "claude-haiku-4-5", "gateway-1"],
])(
  "records a turn's cause once, on its own first record, with %s",
  (_, subModel, replyModel) => {
    const { orders, opened } = run(subModel, replyModel);
    expect(orders).toBeGreaterThan(10_000);
    // The walk reached orders in which two turns each had a record of their own.
    expect(opened).toBeGreaterThan(0);
  },
  30_000,
);
