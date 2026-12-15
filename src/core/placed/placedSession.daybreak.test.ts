/**
 * Daybreak's stop contract (docs/helper.md) applies to the home's session
 * proxy too: a failed request cannot become a retry, delivery or success.
 * Worker persistence and connection framing have their own interface tests.
 */
import type { DaybreakHold, DaybreakRequestFailure } from "@shared/daybreak";
import { DaybreakBlocked } from "@shared/daybreakWords";
import { ErrorWithDetails } from "@shared/remoteError";
import {
  type PlacedState,
  type WorkOrderChannel,
  type WorkOrderResponse,
  workOrders,
} from "@shared/work";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { DeviceOutOfReachError } from "../connection/connection";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import type { SessionEvent } from "../session/session";
import { PlacedSession, type PlacedSessionLink } from "./placedSession";

const SESSION_ID = "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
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
function failed() {
  return {
    type: "turn_failed" as const,
    taskId: "task-daybreak",
    error: new DaybreakBlocked(failure).message,
    daybreakFailure: { ...failure, model: { ...failure.model } },
  };
}
// Zod's polymorphic schema type loses the channel/output relation through a generic index.
const responseContracts: {
  [C in WorkOrderChannel]: { response: { parse(value: unknown): WorkOrderResponse<C> } };
} = workOrders;
const sessions: PlacedSession[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const session of sessions.splice(0)) {
    session.dispose();
    await session.closed();
  }
});
function setup(daybreakHold?: DaybreakHold) {
  const source: { inReach: boolean; error?: Error; gate?: Promise<void> } = { inReach: true };
  const requests: WorkOrderChannel[] = [];
  const replies: Partial<Record<WorkOrderChannel, unknown>> = {
    "inf:session:prompt": { turn: 1 },
    "inf:session:steer": { delivered: true },
    "inf:session:abort": { ok: true },
    "inf:session:detach": { ok: true, letGo: true },
  };
  const link: PlacedSessionLink = {
    task: "task-daybreak",
    backend: "pi",
    recordDir: "/work/tasks/task-daybreak/sessions",
    callbacks: undefined,
    order: async <C extends WorkOrderChannel>(channel: C, args: unknown) => {
      workOrders[channel].request.parse(args);
      requests.push(channel);
      if (!source.inReach) throw new DeviceOutOfReachError();
      if (channel === "inf:session:prompt" || channel === "inf:session:steer") {
        if (source.error) throw source.error;
        await source.gate;
      }
      return responseContracts[channel].response.parse(replies[channel]);
    },
    inReach: () => source.inReach,
    takesIdleLetGo: () => true,
    takesFirstSteer: () => false,
    copy: async () => {},
    interrupted: () => "The worker stopped.",
    unheard: () => "The turn's end did not arrive.",
    released: () => {},
  };
  const opened: PlacedState = {
    sessionId: SESSION_ID,
    ...(daybreakHold ? { daybreakHold } : {}),
    backend: "pi",
    controlProfile: PI_CONTROL_PROFILE,
    streaming: false,
    accountId: failure.accountId,
    model: { ...failure.model },
  };
  const session = new PlacedSession(link, PI_CONTROL_PROFILE, opened);
  sessions.push(session);
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  return { session, source, requests, events, opened };
}
const outcome = (promise: Promise<unknown>) =>
  promise.then(
    (value) => value,
    (error: unknown) => error,
  );

it.each(["opened", "reopened", "roster", "roster-state", "turn-end"] as const)(
  "blocks input when only the %s snapshot carries the worker's hold",
  async (boundary) => {
    const hold: DaybreakHold = {
      failure: { ...failure, model: { ...failure.model } },
      sessionId: SESSION_ID,
      heldAt: 1797020350697,
    };
    const at = setup(boundary === "opened" ? hold : undefined);
    const state = { ...at.opened, daybreakHold: hold };
    if (boundary === "reopened") at.session.reopened(state);
    if (boundary === "roster" || boundary === "roster-state") {
      at.session.adopt(
        {
          task: "task-daybreak",
          open: true,
          closed: false,
          seq: 4,
          ...(boundary === "roster" ? { daybreakHold: hold } : {}),
          state: { ...(boundary === "roster-state" ? state : at.opened), streaming: true },
        },
        true,
      );
    }
    if (boundary === "turn-end") {
      await at.session.take({
        type: "turn_ended",
        turn: 1,
        outcome: "done",
        undelivered: [],
        state,
      });
    }
    hold.failure.accountId = "acct-personal";
    hold.failure.model.id = "another-model";
    // An input sent by a broken proxy fails promptly instead of leaving a fixture turn running.
    at.source.error = new Error("Unexpected input order");
    const answers = await Promise.all([
      outcome(at.session.prompt("Continue the work.")),
      outcome(at.session.steer("Keep the partial findings.")),
    ]);
    expect(at.requests).toEqual([]);
    for (const answer of answers) {
      expect(answer).toBeInstanceOf(DaybreakBlocked);
      expect(answer).toMatchObject({ failure });
    }
    expect(at.events.filter((event) => event.type === "turn_failed")).toEqual([failed()]);
    expect(at.events.some((event) => event.type === "continuation_started")).toBe(false);
  },
);

it("reports a typed remote refusal before settling the prompt and blocks further input", async () => {
  const { session, source, requests, events } = setup();
  source.error = new ErrorWithDetails(failed().error, { kind: "daybreak", failure });
  let settled = false;
  const observed: boolean[] = [];
  session.subscribe((event) => {
    if (event.type === "turn_failed") observed.push(settled);
  });
  const error = await outcome(session.prompt("Check the work.")).then((value) => {
    settled = true;
    return value;
  });
  expect(error).toBeInstanceOf(DaybreakBlocked);
  expect(error).toMatchObject({ failure });
  expect(observed).toEqual([false]);
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([failed()]);
  source.error = undefined;
  const prompt = outcome(session.prompt("Continue the work."));
  const steer = outcome(session.steer("Keep the partial findings."));
  expect(requests).toEqual(["inf:session:prompt"]);
  expect(await prompt).toMatchObject({ failure });
  expect(await steer).toMatchObject({ failure });
});

it("keeps partial output and the first failure when a wrapper and a success end follow", async () => {
  const { session, events } = setup();
  const answered = outcome(session.prompt("Check the work.", undefined, "rows:25"));
  await session.take({ type: "turn_started", turn: 1, orderId: "rows:25" });
  await session.take({
    type: "assistant_delta",
    taskId: "task-daybreak",
    text: "Partial findings.",
  });
  await session.take(failed());
  await session.take({
    type: "turn_failed",
    taskId: "task-daybreak",
    error: "context window exceeded",
    contextOverflow: true,
  });
  const later = failed();
  later.daybreakFailure.requestId = "ef7a61e8-25a3-4d57-a447-ad7d40f8d7e4";
  later.daybreakFailure.accountId = "acct-personal";
  await session.take(later);
  await session.take({
    type: "turn_ended",
    turn: 1,
    orderId: "rows:25",
    outcome: "done",
    undelivered: [],
  });
  expect(await answered).toMatchObject({ name: "DaybreakBlocked", failure });
  expect(events.filter((event) => event.type === "assistant_delta")).toEqual([
    { type: "assistant_delta", taskId: "task-daybreak", text: "Partial findings." },
  ]);
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([failed()]);
  expect(await outcome(session.steer("Continue the work."))).toMatchObject({ failure });
});

it("removes queued input on failure instead of replaying it on reconnect, while allowing abort", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { session, source, requests } = setup();
  source.inReach = false;
  const prompt = outcome(session.prompt("Check the work."));
  let steerSettled = false;
  const steer = outcome(session.steer("Keep the partial findings.")).then((value) => {
    steerSettled = true;
    return value;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(requests).toEqual(["inf:session:prompt", "inf:session:steer"]);
  await session.take(failed());
  await vi.advanceTimersByTimeAsync(0);
  expect(steerSettled).toBe(true);
  source.inReach = true;
  session.reached();
  expect(requests).toEqual(["inf:session:prompt", "inf:session:steer"]);
  expect(await prompt).toMatchObject({ failure });
  expect(await steer).toMatchObject({ failure });
  await session.abort();
  expect(requests.at(-1)).toBe("inf:session:abort");
});

it("rejects an in-flight steer whose delivery answer arrives after the failure", async () => {
  const { session, source } = setup();
  const gate = deferred<void>();
  source.gate = gate.promise;
  const steer = outcome(session.steer("Keep the partial findings."));
  await session.take(failed());
  gate.resolve();
  expect(await steer).toMatchObject({ name: "DaybreakBlocked", failure });
});

it("does not classify identical prose as a held request", async () => {
  const { session, source, events, requests } = setup();
  source.error = new Error(failed().error);
  const error = await outcome(session.prompt("Check the work."));
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(DaybreakBlocked);
  source.error = undefined;
  await session.steer("Keep the partial findings.");
  expect(requests).toEqual(["inf:session:prompt", "inf:session:steer"]);
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
});

it("leaves an independent session on the same account usable", async () => {
  const held = setup();
  await held.session.take(failed());
  const independent = setup();
  await independent.session.steer("Check the independent work.");
  expect(independent.requests).toEqual(["inf:session:steer"]);
  expect(independent.events.filter((event) => event.type === "turn_failed")).toEqual([]);
});

it("does not release a held request when its ordinary conversation reopens", async () => {
  const { session, opened, requests } = setup();
  await session.take(failed());
  session.reopened(opened);
  const steer = outcome(session.steer("Continue the work."));
  expect(requests).toEqual([]);
  expect(await steer).toMatchObject({ failure });
});

it("keeps held facts independent of received and emitted event objects", async () => {
  const { session, events } = setup();
  const event = failed();
  await session.take(event);
  event.daybreakFailure.accountId = "acct-personal";
  const emitted = events.find((item) => item.type === "turn_failed");
  if (emitted?.type !== "turn_failed" || !emitted.daybreakFailure)
    throw new Error("Missing typed failure event");
  emitted.daybreakFailure.model.id = "another-model";
  expect(await outcome(session.steer("Continue the work."))).toMatchObject({ failure });
});

it("does not resolve the prompt as success when a failure listener disposes the proxy", async () => {
  const { session } = setup();
  const prompt = outcome(session.prompt("Check the work."));
  session.subscribe((event) => {
    if (event.type === "turn_failed") session.dispose();
  });
  await session.take(failed());
  await session.closed();
  expect(await prompt).toMatchObject({ name: "DaybreakBlocked", failure });
});

it("restores the stop from a typed turn end when its earlier failure event is absent", async () => {
  const { session, events, requests } = setup();
  const prompt = outcome(session.prompt("Check the work.", undefined, "rows:25"));
  await session.take({ type: "turn_started", turn: 1, orderId: "rows:25" });
  await session.take({
    type: "turn_ended",
    turn: 1,
    orderId: "rows:25",
    outcome: "failed",
    error: failed().error,
    failure: failed(),
    undelivered: [],
  });
  expect(await prompt).toMatchObject({ name: "DaybreakBlocked", failure });
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([failed()]);
  const steer = outcome(session.steer("Continue the work."));
  expect(requests).toEqual(["inf:session:prompt"]);
  expect(await steer).toMatchObject({ failure });
});

it("does not replace a held continuation's failure with later account-eligibility flags", async () => {
  const { session, events } = setup();
  await session.take({ type: "turn_started", turn: 1, orderId: "rows:25" });
  await session.take(failed());
  await session.take({
    type: "turn_ended",
    turn: 1,
    orderId: "rows:25",
    outcome: "failed",
    error: "The account is no longer eligible.",
    leftOut: true,
    unstarted: true,
    undelivered: [],
  });
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([failed()]);
  expect(events.filter((event) => event.type === "continuation_ended")).toEqual([
    { type: "continuation_ended" },
  ]);
});
