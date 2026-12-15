/**
 * The accepted Daybreak specification forbids automatic continuation after a
 * typed failure. These cases exercise worker admission and durable task state;
 * transport fixtures separately own the actual provider request and confirmation.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DaybreakHold, DaybreakRequestFailure } from "@shared/daybreak";
import { type PlacedSpec, type WorkOrderResponse, workOrders, workRequests } from "@shared/work";
import { afterEach, describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { type FakeSession, fakeBinding, fakeSession } from "../../../tests/helpers/fakeSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { PlacedTasks } from "./placedTasks";
import { SessionHost } from "./sessionHost";

function assertRoster(value: unknown): asserts value is WorkOrderResponse<"inf:session:roster"> {
  // Keep the original objects for alias checks; parsing alone would hide shared mutable state.
  workOrders["inf:session:roster"].response.parse(value);
}

const TASK = "task-daybreak";
const failure: DaybreakRequestFailure = {
  requestId: "7b67db20-c47b-48f1-b50e-3e895aec7ccf",
  accountId: "acct-codex",
  model: { provider: "openai-codex", id: "gpt-6.1-sol" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed",
  failure: "unconfirmed",
};
const spec: PlacedSpec = {
  binding: { backend: "pi", provider: failure.model.provider, accountId: failure.accountId },
  model: failure.model,
  thinking: { level: "off" },
  instructions: "Check the retained work and report what you find.",
  tools: [],
};
const hosts: SessionHost[] = [];
const stores: PlacedTasks[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const store of stores.splice(0)) await store.closeOutboxes();
});

function store(root = scratchDir("infinitary-daybreak-worker-")) {
  const tasks = new PlacedTasks(root);
  stores.push(tasks);
  return { tasks, root };
}

function worker(root?: string) {
  const saved = store(root);
  const sessions = new Map<string, FakeSession>();
  let openFailure = false;
  const host = new SessionHost({
    tasks: saved.tasks,
    ask: async (channel, args) => {
      if (channel !== "inf:work:events") throw new Error(`Unexpected worker request: ${channel}`);
      const [request] = workRequests[channel].request.parse(args);
      return { through: request.events.at(-1)?.seq ?? 0, kept: 0 };
    },
    bind: async () => fakeBinding(failure.accountId),
    accounts: {
      of: (binding) => binding.accountId,
      noteCutOff: () => {
        throw new Error("A Daybreak failure is not an account cutoff");
      },
    },
    homeChanges: () => ["daybreak-blue"],
    factories: {
      pi: {
        backend: "pi",
        controlProfile: PI_CONTROL_PROFILE,
        open: async (input) => {
          if (openFailure) throw new Error("Attachment refused by fixture");
          const session = fakeSession({
            owner: input.owner,
            model: input.model,
            controlProfile: PI_CONTROL_PROFILE,
          });
          sessions.set(input.owner, session);
          return session;
        },
      },
    },
  });
  hosts.push(host);
  const open = (task = TASK) =>
    host.answer("inf:session:open", [{ task, orderId: `open:${task}`, spec }]);
  return {
    ...saved,
    host,
    sessions,
    open,
    failOpen: (fail: boolean) => {
      openFailure = fail;
    },
  };
}

async function failedWorker() {
  const h = worker();
  await h.open();
  const session = h.sessions.get(TASK);
  if (!session) throw new Error("The worker did not open its conversation.");
  await h.host.answer("inf:session:prompt", [
    { task: TASK, orderId: "rows:25", text: "Check the work." },
  ]);
  session.emit({ type: "assistant_delta", taskId: TASK, text: "Partial findings." });
  session.emit({
    type: "turn_failed",
    taskId: TASK,
    error: "Daybreak Blue was not confirmed.",
    daybreakFailure: failure,
  });
  session.settle();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await h.tasks.outboxWritten(TASK);
  return { ...h, session };
}

describe("worker-owned Daybreak admission", () => {
  it("does not invent a hold when a legacy task has no state file", () => {
    expect(store().tasks.state(TASK)).not.toHaveProperty("daybreakHold");
  });

  it.each(["truncated", "invalid-hold"] as const)(
    "refuses %s saved state instead of forgetting a possible hold",
    (kind) => {
      const h = store();
      const folders = h.tasks.ensure(TASK);
      const file = join(folders.root, "state.json");
      const broken =
        kind === "truncated"
          ? '{"turn":1,"seq":2,"kept":2,"closed":false,"daybreakHold":'
          : JSON.stringify({
              turn: 1,
              seq: 2,
              kept: 2,
              closed: false,
              daybreakHold: {
                failure: { ...failure, sent: "yes" },
                sessionId: "saved-conversation",
                heldAt: Date.now(),
              },
            });
      writeFileSync(file, broken);
      expect(() => h.tasks.state(TASK)).toThrow();
      expect(readFileSync(file, "utf8")).toBe(broken);
    },
  );

  it.each(["input", "reading"] as const)(
    "keeps the pending state independent of mutations to its %s",
    async (kind) => {
      const h = store();
      const state = {
        turn: 1,
        seq: 2,
        kept: 2,
        closed: false,
        daybreakHold: {
          failure: structuredClone(failure),
          sessionId: "saved-conversation",
          heldAt: Date.now(),
        },
      };
      h.tasks.saveState(TASK, state);
      const changed = kind === "input" ? state : h.tasks.state(TASK);
      if (!changed.daybreakHold) throw new Error("The saved state must retain the hold.");
      changed.daybreakHold.failure.accountId = "acct-personal";
      expect(h.tasks.state(TASK).daybreakHold?.failure.accountId).toBe(failure.accountId);
      await h.tasks.outboxWritten(TASK);
      expect(store(h.root).tasks.state(TASK).daybreakHold?.failure.accountId).toBe(
        failure.accountId,
      );
    },
  );
  it.each(["direct", "queued"] as const)(
    "retains a hold through the %s state writer and a new reader",
    async (kind) => {
      const h = store();
      const hold: DaybreakHold = { failure, sessionId: "saved-conversation", heldAt: Date.now() };
      const state = { turn: 1, seq: 2, kept: 2, closed: false, daybreakHold: hold };
      if (kind === "direct") h.tasks.writeState(TASK, state);
      else {
        h.tasks.saveState(TASK, state);
        await h.tasks.outboxWritten(TASK);
      }
      expect(store(h.root).tasks.state(TASK)).toMatchObject({ daybreakHold: hold });
    },
  );

  it.each(["open", "prompt", "steer"] as const)(
    "refuses a new %s after the failed turn settles",
    async (kind) => {
      const h = await failedWorker();
      const hold = (await h.tasks.readWrittenState(TASK)).daybreakHold;
      expect(hold).toMatchObject({ failure, sessionId: h.session.sessionId });
      const command =
        kind === "open"
          ? h.host.answer("inf:session:open", [
              {
                task: TASK,
                orderId: "open:again",
                spec: { ...spec, fresh: true, notOpened: true },
              },
            ])
          : h.host.answer(kind === "prompt" ? "inf:session:prompt" : "inf:session:steer", [
              { task: TASK, orderId: "rows:26", text: "Continue the work." },
            ]);
      await expect(command).rejects.toMatchObject({ name: "DaybreakBlocked", failure, hold });
      expect(h.session.prompts).toHaveLength(1);
      expect(h.session.steers).toHaveLength(0);
    },
  );

  it("keeps the hold after all failure events are trimmed and the worker restarts", async () => {
    const h = await failedWorker();
    const state = h.tasks.state(TASK);
    expect(state.running).toBeUndefined();
    h.tasks.trim(TASK, state.seq, false);
    await h.tasks.outboxWritten(TASK);
    expect(h.tasks.outbox(TASK, 0)).toEqual([]);
    const hold = (await h.tasks.readWrittenState(TASK)).daybreakHold;
    expect(hold).toMatchObject({ failure, sessionId: h.session.sessionId });
    await h.host.close();
    const again = worker(h.root);
    await expect(again.open()).rejects.toMatchObject({ name: "DaybreakBlocked", failure, hold });
    expect(again.sessions.size).toBe(0);
    expect(again.tasks.state(TASK)).toMatchObject({ daybreakHold: { failure } });
  });

  it("keeps the first typed failure rather than a later generic wrapper", async () => {
    const h = worker();
    await h.open();
    const session = h.sessions.get(TASK);
    if (!session) throw new Error("The worker did not open its conversation.");
    await h.host.answer("inf:session:prompt", [
      { task: TASK, orderId: "rows:25", text: "Check the work." },
    ]);
    session.emit({
      type: "turn_failed",
      taskId: TASK,
      error: "Daybreak Blue was not confirmed.",
      daybreakFailure: failure,
    });
    session.emit({
      type: "turn_failed",
      taskId: TASK,
      error: "context window exceeded",
      contextOverflow: true,
    });
    session.settle();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await h.tasks.outboxWritten(TASK);
    const ended = h.tasks.outbox(TASK, 0).find((row) => row.event.type === "turn_ended");
    expect(ended?.event).toMatchObject({
      outcome: "failed",
      failure: { daybreakFailure: failure },
    });
    expect(h.tasks.state(TASK)).toMatchObject({ daybreakHold: { failure } });
  });

  it("does not stop an independent task on the same account", async () => {
    const h = await failedWorker();
    await h.open("task-independent");
    await expect(
      h.host.answer("inf:session:prompt", [
        { task: "task-independent", orderId: "rows:27", text: "Check independent work." },
      ]),
    ).resolves.toEqual({ turn: 1 });
    expect(h.sessions.get("task-independent")?.prompts).toEqual([
      { text: "Check independent work." },
    ]);
    expect(h.tasks.state(TASK)).toMatchObject({ daybreakHold: { failure } });
    const roster = workOrders["inf:session:roster"].response.parse(
      await h.host.answer("inf:session:roster", []),
    );
    const independent = roster.tasks.find((row) => row.task === "task-independent");
    expect(independent).toMatchObject({
      task: "task-independent",
      open: true,
      accountId: failure.accountId,
    });
    expect(independent).not.toHaveProperty("daybreakHold");
  });

  it.each(["live", "client-detached", "restarted"] as const)(
    "reports the saved hold independently of a %s conversation",
    async (mode) => {
      const h = await failedWorker();
      const expected = (await h.tasks.readWrittenState(TASK)).daybreakHold;
      expect(expected).toMatchObject({ failure, sessionId: h.session.sessionId });
      let host = h.host;
      if (mode === "client-detached") {
        await expect(
          host.answer("inf:session:detach", [{ task: TASK, orderId: "detach:held" }]),
        ).resolves.toEqual({ ok: true, letGo: true });
        expect(h.session.detaches).toBe(1);
      } else if (mode === "restarted") {
        h.tasks.trim(TASK, h.tasks.state(TASK).seq, false);
        await h.tasks.outboxWritten(TASK);
        expect(h.tasks.outbox(TASK, 0)).toEqual([]);
        await host.close();
        await h.tasks.closeOutboxes();
        host = worker(h.root).host;
      }
      const wire = workOrders["inf:session:roster"].response.parse(
        JSON.parse(JSON.stringify(await host.answer("inf:session:roster", []))),
      );
      const row = wire.tasks.find((row) => row.task === TASK);
      expect(row).toMatchObject({ daybreakHold: expected });
      if (mode !== "restarted") {
        expect(row?.open).toBe(true);
        expect(row?.state).toMatchObject({ daybreakHold: expected });
      } else {
        expect(row?.open).toBe(false);
        expect(row?.state).toBeUndefined();
      }
    },
  );

  it("keeps returned roster and live-state holds independent of the worker's saved stop", async () => {
    const h = await failedWorker();
    const expected = (await h.tasks.readWrittenState(TASK)).daybreakHold;
    if (!expected) throw new Error("Missing saved worker hold");
    const roster = await h.host.answer("inf:session:roster", []);
    assertRoster(roster);
    const row = roster.tasks.find((row) => row.task === TASK);
    expect(row).toMatchObject({ daybreakHold: expected, state: { daybreakHold: expected } });
    if (!row?.daybreakHold || !row.state?.daybreakHold)
      throw new Error("Missing worker hold snapshots");
    row.daybreakHold.failure.accountId = "acct-personal";
    row.state.daybreakHold.failure.model.id = "another-model";
    const again = workOrders["inf:session:roster"].response.parse(
      await h.host.answer("inf:session:roster", []),
    );
    expect(again.tasks.find((row) => row.task === TASK)).toMatchObject({
      daybreakHold: expected,
      state: { daybreakHold: expected },
    });
    expect((await h.tasks.readWrittenState(TASK)).daybreakHold).toEqual(expected);
    await expect(
      h.host.answer("inf:session:prompt", [
        { task: TASK, orderId: "rows:29", text: "Continue the work." },
      ]),
    ).rejects.toMatchObject({ name: "DaybreakBlocked", failure });
  });

  it("carries the saved hold in the turn-end state snapshot", async () => {
    const h = await failedWorker();
    const expected = (await h.tasks.readWrittenState(TASK)).daybreakHold;
    if (!expected) throw new Error("Missing saved worker hold");
    const ended = h.tasks.outbox(TASK, 0).find((row) => row.event.type === "turn_ended");
    if (!ended) throw new Error("Missing worker turn-end event");
    const [wire] = workRequests["inf:work:events"].request.parse(
      JSON.parse(JSON.stringify([{ task: TASK, events: [ended] }])),
    );
    expect(wire.events).toHaveLength(1);
    expect(wire.events[0]?.event).toMatchObject({
      type: "turn_ended",
      state: { daybreakHold: expected },
    });
  });
});

// The accepted recovery rule requires the explicit identity, confirmed closure and sticky holds.
describe("worker-owned explicit Daybreak recovery", () => {
  const retry = (h: ReturnType<typeof worker>, hold: DaybreakHold, asked = spec) =>
    h.host.answer("inf:session:open", [
      {
        task: TASK,
        orderId: "retry:daybreak",
        spec: {
          ...asked,
          daybreakRetry: { requestId: hold.failure.requestId, sessionId: hold.sessionId },
        },
      },
    ]);
  const savedHold = async (h: ReturnType<typeof worker>) => {
    const hold = (await h.tasks.readWrittenState(TASK)).daybreakHold;
    if (!hold) throw new Error("Missing failed worker hold");
    return hold;
  };

  it("recovers only the named request, preserves its account/model and consumes recovery on input", async () => {
    const h = await failedWorker();
    const hold = await savedHold(h);
    const answer = await retry(h, hold);
    expect(h.session.disposed).toBe(true);
    expect(answer).toMatchObject({
      state: { accountId: failure.accountId, model: failure.model, daybreakRecovered: hold },
    });
    expect((await h.tasks.readWrittenState(TASK)).daybreakHold).toBeUndefined();
    const replacement = h.sessions.get(TASK);
    expect(replacement).not.toBe(h.session);
    expect(replacement?.prompts).toEqual([]);
    await retry(h, hold);
    expect(h.sessions.get(TASK)).toBe(replacement);
    await h.host.answer("inf:session:prompt", [
      { task: TASK, orderId: "rows:26", text: "Continue the retained work." },
    ]);
    expect(replacement?.prompts).toEqual([{ text: "Continue the retained work." }]);
    await expect(retry(h, hold)).rejects.toThrow("no longer names");
    replacement?.settle();
  });

  it.each(["request", "session", "account", "model"] as const)(
    "refuses a mismatched %s before teardown",
    async (kind) => {
      const h = await failedWorker();
      const hold = await savedHold(h);
      const token = { ...hold, failure: { ...hold.failure } };
      const asked = { ...spec, binding: { ...spec.binding }, model: { ...failure.model } };
      if (kind === "request") token.failure.requestId = "another-request";
      if (kind === "session") token.sessionId = "another-session";
      if (kind === "account") asked.binding.accountId = "acct-other";
      if (kind === "model") asked.model.id = "gpt-6.2-sol";
      await expect(retry(h, token, asked)).rejects.toThrow();
      expect(h.session.disposed).toBe(false);
      expect(await savedHold(h)).toEqual(hold);
    },
  );

  it("waits for producer closure and preserves the hold while waiting", async () => {
    const h = await failedWorker();
    const hold = await savedHold(h);
    const closing = deferred<void>();
    const entered = deferred<void>();
    const closed = h.session.closed;
    h.session.closed = () => {
      entered.resolve();
      return closing.promise;
    };
    const opening = retry(h, hold);
    await entered.promise;
    expect(h.sessions.get(TASK)).toBe(h.session);
    expect(await savedHold(h)).toEqual(hold);
    closing.resolve();
    await opening;
    h.session.closed = closed;
    expect(h.session.disposed).toBe(true);
    expect(h.sessions.get(TASK)).not.toBe(h.session);
  });

  it("keeps a rejected close reachable for a later explicit retry", async () => {
    const h = await failedWorker();
    const hold = await savedHold(h);
    const closed = h.session.closed;
    h.session.closed = async () => {
      throw new Error("Producer closure not confirmed");
    };
    await expect(retry(h, hold)).rejects.toThrow("Producer closure not confirmed");
    expect(await savedHold(h)).toEqual(hold);
    expect(h.sessions.get(TASK)).toBe(h.session);
    h.session.closed = closed;
    await retry(h, hold);
    expect((await h.tasks.readWrittenState(TASK)).daybreakHold).toBeUndefined();
  });

  it("keeps an attachment failure held until another explicit retry", async () => {
    const h = await failedWorker();
    const hold = await savedHold(h);
    h.failOpen(true);
    await expect(retry(h, hold)).rejects.toThrow("Attachment refused by fixture");
    expect(await savedHold(h)).toEqual(hold);
    await expect(h.open()).rejects.toMatchObject({ failure });
    h.failOpen(false);
    await retry(h, hold);
    expect((await h.tasks.readWrittenState(TASK)).daybreakHold).toBeUndefined();
  });

  it("reattaches a lost recovery answer after worker restart without authorizing a provider request", async () => {
    const h = await failedWorker();
    const hold = await savedHold(h);
    await retry(h, hold);
    await h.host.close();
    await h.tasks.closeOutboxes();
    const restarted = worker(h.root);
    await expect(retry(restarted, hold)).resolves.toMatchObject({
      state: { daybreakRecovered: hold },
    });
    expect(restarted.sessions.get(TASK)?.prompts).toEqual([]);
    expect((await restarted.tasks.readWrittenState(TASK)).daybreakHold).toBeUndefined();
  });
});
