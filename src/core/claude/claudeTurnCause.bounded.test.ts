import type { FmEvent, FmUsage } from "@shared/events";
import { expect, it } from "vitest";
import { wakeTakenBy } from "../orchestrator/wakes";
import { ClaudeCallUsage } from "./claudeCallUsage";

/**
 * A bounded check of the rule in docs/usage.md, "What woke it": what woke a
 * Claude turn is recorded once, on the first record of that turn's own
 * conversation, never on a subagent's record or another turn's, in whatever
 * order the client's cost reports arrive. A turn whose client goes on by
 * itself after its answer, because a job ended, names that end the same way.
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
 * `job`: a background job ends, which the client tells its model with the
 * next request; `result`: the client's result; `over`: the turn is over, cut when its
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
  "job",
  "result",
  "over",
] as const;
type Event = (typeof EVENTS)[number];
type Request = { id: string; bit: number; model: string; turn?: number };

class World {
  private readonly records: { bits: number; cause: string | undefined; due: string | undefined }[] =
    [];
  /** The requests of the running turn's own conversation, by their bits. */
  private own = 0;
  /** What the running turn's next own record must name. */
  private due: string | undefined;
  /** The model has not been asked since the turn began or its last result. */
  private fresh = false;
  /** A job ended and the model has not been told. */
  private untold = false;
  /** The running turn has a record of its own. */
  private named = false;
  /** How many turns had a record of their own, and how many went on after one as a job ended. */
  readonly seen = { opened: 0, wentOn: 0 };
  private calls = this.newCalls();
  private wokenBy: string | undefined;
  private turn = 0;
  private stage: "idle" | "hosted" | "running" = "idle";
  /** The running turn's own answers so far. */
  private answers = 0;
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
    const bits = (usage.models ?? []).reduce((sum, part) => sum + (part.input ?? 0), 0);
    const takes = this.stage === "running" && (bits & this.own) !== 0;
    this.records.push({ bits, cause, due: takes ? this.due : undefined });
    if (!takes) return;
    if (!this.named) this.seen.opened += 1;
    this.named = true;
    this.due = undefined;
  }

  /** The turn's own model is asked, and told of every job's end so far. */
  private ask(): void {
    if (this.fresh && this.untold && this.answers > 0) {
      if (this.due === undefined) this.seen.wentOn += 1;
      this.due = "job-exit";
    }
    this.fresh = false;
    this.untold = false;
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
      case "job":
        return this.stage === "running" && !this.untold;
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
        if (byJob) this.untold = true;
        this.due = byJob ? "job-exit" : `cause-${this.turn}`;
        this.own = 0;
        this.named = false;
        this.answers = 0;
        this.fresh = true;
        this.calls.turnBegan(() => this.untold, byJob);
        return;
      }
      case "own":
        this.own |= this.bits;
        this.request({ model: MAIN, turn: this.turn });
        this.ask();
        return;
      case "bare":
        this.send({ id: "req-bare", model: MAIN, turn: this.turn });
        this.ask();
        return;
      case "job":
        this.untold = true;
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
        // A result before the model was asked answers nothing of this turn's.
        if (!this.fresh) this.answers += 1;
        this.fresh = true;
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

  check(trace: () => string): void {
    for (const { bits, cause, due } of this.records)
      if (cause !== due) expect.fail(`${trace()}: ${bits} got ${cause}, not ${due}`);
  }
}

/** The first two events of every order: nothing else can happen before them. */
const BEGUN = ["host", "session"] as const satisfies readonly Event[];

function run(subModel: string, replyModel: string) {
  const reached = { orders: 0, twoTurns: 0, wentOn: 0 };
  const walk = (events: readonly Event[]) => {
    const world = new World(subModel, replyModel);
    for (const event of events) world.apply(event);
    // A whole order's check covers each of its beginnings.
    if (events.length === BEGUN.length + STEPS) {
      world.check(() => events.join(" "));
      reached.orders += 1;
      if (world.seen.opened > 1) reached.twoTurns += 1;
      if (world.seen.wentOn > 0) reached.wentOn += 1;
      return;
    }
    for (const event of EVENTS) if (world.can(event)) walk([...events, event]);
  };
  walk(BEGUN);
  return reached;
}

it.each([
  ["subagents on a model of their own", "claude-haiku-4-5", MAIN],
  ["subagents on the turn's own model", MAIN, MAIN],
  ["replies a gateway names its own way", "claude-haiku-4-5", "gateway-1"],
])(
  "records a turn's cause once, on its own first record, with %s",
  (_, subModel, replyModel) => {
    const { orders, twoTurns, wentOn } = run(subModel, replyModel);
    expect(orders).toBeGreaterThan(10_000);
    // The walk reached orders in which two turns each had a record of their
    // own, and ones in which a job's end made a turn go on.
    expect(twoTurns).toBeGreaterThan(0);
    expect(wentOn).toBeGreaterThan(0);
  },
  30_000,
);
