/**
 * The accepted Daybreak specification stops automatic continuation after a
 * mismatched completion without losing retained input or treating partial
 * output as a successful report. These cases exercise the durable crew owner;
 * the request tests own production transport and provider confirmation.
 */
import { CardChoiceUnavailableError } from "@core/orchestrator/cardActions";
import { crewDaybreakFailureCard } from "@core/orchestrator/hostCards";
import { CardStore } from "@core/storage/cardStore";
import { InboxStore } from "@core/storage/inboxStore";
import type { DaybreakRequestFailure } from "@shared/daybreak";
import { describe, expect, it } from "vitest";
import {
  catalogLessRouter,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  tick,
} from "./helpers/crewHarness";
import { deferred } from "./helpers/deferred";
import { idleLadderHarness, minutes, settle } from "./helpers/idleLadderHarness";

fakeCrewTimersEachTest();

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

describe("Daybreak crew holds", () => {
  const { clock, stopped } = idleLadderHarness();

  it("persists the first failure before settlement and retains guidance without an automatic retry", async () => {
    const h = await stopped();
    const { supervisor, crewmate, taskId, inbox, events, specs } = h;
    await supervisor.steer.steerCrewmate(taskId, "Check the retained input.");
    await settle();
    const prompts = crewmate.promptCalls.length;
    const opened = specs.length;
    const reports = events.filter((event) => event.type === "task_report").length;
    const [input] = inbox.inFlight(taskId);
    if (!input) throw new Error("The running prompt did not claim its input.");
    const other = inbox.enqueue("task-other", "Independent work.");
    crewmate.emit({ type: "assistant_delta", taskId, text: "Partial findings." });
    crewmate.emit({
      type: "turn_failed",
      taskId,
      error: "Daybreak Blue was not confirmed.",
      daybreakFailure: failure,
    });
    expect(inbox.daybreakHold(taskId)).toMatchObject({ failure, sessionId: crewmate.sessionId });
    await expect(supervisor.steer.steerCrewmate(taskId, "Keep this message too.")).resolves.toBe(
      "recorded-held",
    );
    crewmate.emit({
      type: "turn_failed",
      taskId,
      error: "context window exceeded",
      contextOverflow: true,
    });
    await endTurn(crewmate, taskId);
    expect(
      events.filter((event) => event.type === "turn_failed" && event.taskId === taskId),
    ).toEqual([expect.objectContaining({ daybreakFailure: failure })]);
    expect(inbox.daybreakHold(taskId)?.failure).toEqual(failure);
    expect(inbox.get(input.id)).toMatchObject({
      attempts: 0,
      deliveredAt: null,
      nextAttemptAt: null,
    });
    expect(inbox.outage(taskId).failures).toBe(0);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "assistant_delta", taskId, text: "Partial findings." }),
    );
    expect(events.filter((event) => event.type === "task_report")).toHaveLength(reports);
    expect(inbox.pending("task-other", Number.MAX_SAFE_INTEGER).map((row) => row.id)).toEqual([
      other,
    ]);
    clock.now += minutes(60);
    supervisor.watch.reconcileIdle(clock.now);
    await supervisor.watch.sweepInbox(clock.now);
    await settle();
    expect(crewmate.promptCalls).toHaveLength(prompts);
    expect(specs).toHaveLength(opened);
    expect(inbox.allFor(taskId)).toHaveLength(2);
  });

  it("offers a request-bound Retry and waits for the failed session to close", async () => {
    const h = await stopped(
      {
        realRouter: (db) => catalogLessRouter(db, [failure.model]),
        accounts: {
          selectForSpawn: () => failure.accountId,
          reselectForResume: () => ({ accountId: "acct-personal", changed: true }),
          labelOf: (id) => (id === failure.accountId ? "Work" : "Personal"),
        },
      },
      fakeCrewmate({ model: failure.model }),
    );
    expect(h.sessions.open.mock.calls[0]?.[0].binding.accountId).toBe(failure.accountId);
    const { supervisor, crewmate, taskId, inbox } = h;
    const closed = deferred<void>();
    crewmate.closed = () => closed.promise;
    const next = fakeCrewmate({ sessionId: "after-daybreak-retry", model: failure.model });
    let failureAtOpen: DaybreakRequestFailure | undefined;
    h.sessions.open.mockImplementationOnce(async () => {
      failureAtOpen = inbox.daybreakHold(taskId)?.failure;
      return next;
    });
    try {
      await supervisor.steer.steerCrewmate(taskId, "Check the retained input.");
      await settle();
      crewmate.emit({
        type: "turn_failed",
        taskId,
        error: "Daybreak Blue was not confirmed.",
        daybreakFailure: failure,
      });
      await endTurn(crewmate, taskId);
      const card = supervisor.cards
        .snapshot()
        .find((entry) => entry.id === `card-task-daybreak-${taskId}`);
      expect(card).toBeDefined();
      const action = card?.actions[0];
      if (!card || !action) throw new Error("The failed task must offer Retry.");
      expect(card.taskId).toBe(taskId);
      expect(action.effect).toEqual({
        kind: "host",
        op: "continue-task",
        arg: taskId,
        daybreakRequestId: failure.requestId,
      });
      expect(() =>
        supervisor.hostOps.runHostOp({ kind: "host", op: "continue-task", arg: taskId }),
      ).toThrow(CardChoiceUnavailableError);
      expect(() =>
        supervisor.hostOps.runHostOp({
          kind: "host",
          op: "continue-task",
          arg: taskId,
          daybreakRequestId: "stale-request",
        }),
      ).toThrow(CardChoiceUnavailableError);
      supervisor.cardActions.act(card.id, action.id);
      await settle();
      await expect(supervisor.sessions.resumeTask(taskId)).rejects.toMatchObject({
        name: "DaybreakBlocked",
        failure,
      });
      expect(inbox.daybreakHold(taskId)?.failure).toEqual(failure);
      expect(next.promptCalls).toHaveLength(0);
      closed.resolve();
      await tick();
      expect(inbox.daybreakHold(taskId)).toBeUndefined();
      expect(next.promptCalls).toHaveLength(1);
      expect(h.sessions.open.mock.calls[1]?.[0].binding.accountId).toBe(failure.accountId);
      expect(failureAtOpen).toEqual(failure);
      expect(next.promptCalls[0]).toContain("Check the retained input.");
      const later = { ...failure, requestId: "ef7a61e8-25a3-4d57-a447-ad7d40f8d7e4" };
      next.emit({
        type: "turn_failed",
        taskId,
        error: "Daybreak Blue was not confirmed.",
        daybreakFailure: later,
      });
      await endTurn(next, taskId);
      expect(supervisor.cards.get(card.id)?.actions[0]?.id).not.toBe(action.id);
      expect(() => supervisor.cardActions.act(card.id, action.id)).toThrow(
        CardChoiceUnavailableError,
      );
      expect(inbox.daybreakHold(taskId)?.failure).toEqual(later);
      expect(next.promptCalls).toHaveLength(1);
    } finally {
      closed.resolve();
      await settle();
    }
  });

  it("starts one explicitly requested continuation when a held task has no retained input", async () => {
    const h = await stopped();
    const { supervisor, taskId, inbox } = h;
    inbox.holdDaybreak(taskId, { failure, sessionId: h.crewmate.sessionId });
    supervisor.turns.presentDaybreakFailure(taskId);
    const next = fakeCrewmate({ sessionId: "after-empty-hold" });
    h.sessions.open.mockResolvedValueOnce(next);
    const id = `card-task-daybreak-${taskId}`;
    const action = supervisor.cards.get(id)?.actions[0];
    if (!action) throw new Error("The failure must offer Retry.");
    expect(inbox.allFor(taskId)).toEqual([]);
    expect(next.promptCalls).toHaveLength(0);
    supervisor.cardActions.act(id, action.id);
    await tick();
    expect(inbox.daybreakHold(taskId)).toBeUndefined();
    expect(next.promptCalls).toEqual([
      expect.stringContaining("Carry on with your task from where its record shows it stands."),
    ]);
    await endTurn(next, taskId, "Checked the retained work.");
  });

  it("retains a failed teardown across repeated task Retry choices", async () => {
    const h = await stopped();
    const { supervisor, crewmate, taskId, inbox } = h;
    const closed = deferred<void>();
    crewmate.closed = () => closed.promise;
    try {
      await supervisor.steer.steerCrewmate(taskId, "Check the retained input.");
      await settle();
      crewmate.emit({
        type: "turn_failed",
        taskId,
        error: "Daybreak Blue was not confirmed.",
        daybreakFailure: failure,
      });
      await endTurn(crewmate, taskId);
      const id = `card-task-daybreak-${taskId}`;
      const action = supervisor.cards.get(id)?.actions[0];
      if (!action) throw new Error("The failure must offer Retry.");
      supervisor.cardActions.act(id, action.id);
      closed.reject(new Error("EIO: i/o error, write"));
      await tick();
      expect(supervisor.cards.get(id)?.body).toContain("EIO: i/o error, write");
      supervisor.turns.restoreDaybreakHolds();
      expect(supervisor.cards.get(id)?.body).toContain("EIO: i/o error, write");
      supervisor.cardActions.act(id, action.id);
      await tick();
      expect(inbox.daybreakHold(taskId)?.failure).toEqual(failure);
      expect(h.sessions.open).toHaveBeenCalledTimes(1);
    } finally {
      closed.resolve();
      await tick();
    }
  });

  it("keeps the hold through a failed reopen until another explicit Retry succeeds", async () => {
    const h = await stopped();
    const { supervisor, crewmate, taskId, inbox } = h;
    await supervisor.steer.steerCrewmate(taskId, "Check the retained input.");
    await settle();
    crewmate.emit({
      type: "turn_failed",
      taskId,
      error: "Daybreak Blue was not confirmed.",
      daybreakFailure: failure,
    });
    await endTurn(crewmate, taskId);
    const id = `card-task-daybreak-${taskId}`;
    const action = supervisor.cards.get(id)?.actions[0];
    if (!action) throw new Error("The failure must offer Retry.");
    h.sessions.open.mockRejectedValueOnce(new Error("Cannot reopen saved conversation."));
    supervisor.cardActions.act(id, action.id);
    await tick();
    expect(inbox.daybreakHold(taskId)?.failure).toEqual(failure);
    expect(supervisor.cards.get(id)?.body).toContain("Cannot reopen saved conversation.");
    expect(inbox.allFor(taskId)).toEqual([
      expect.objectContaining({ attempts: 0, failures: 0, deliveredAt: null }),
    ]);
    const next = fakeCrewmate({ sessionId: "after-reopen-error" });
    h.sessions.open.mockResolvedValueOnce(next);
    supervisor.cardActions.act(id, action.id);
    await tick();
    expect(inbox.daybreakHold(taskId)).toBeUndefined();
    expect(next.promptCalls).toHaveLength(1);
  });

  it.each(["missing", "matching", "stale"] as const)(
    "restores a %s recovery card from a saved task hold without attaching",
    async (kind) => {
      const h = await stopped();
      h.inbox.holdDaybreak(h.taskId, { failure, sessionId: h.crewmate.sessionId });
      if (kind !== "missing") {
        h.supervisor.cards.put({
          ...crewDaybreakFailureCard(
            { id: h.taskId, title: "Job" },
            kind === "matching" ? failure : { ...failure, requestId: "stale-request" },
            "EIO: i/o error, write",
          ),
          createdAt: clock.now,
        });
      }
      await h.supervisor.disposeAll();
      let opens = 0;
      const inbox = new InboxStore(h.db);
      const running = reboot(
        h,
        async () => {
          opens++;
          return fakeCrewmate();
        },
        { inbox, cardStore: new CardStore(h.db) },
      );
      try {
        running.turns.restoreDaybreakHolds();
        const card = running.cards.get(`card-task-daybreak-${h.taskId}`);
        expect(card?.actions[0]?.effect).toEqual({
          kind: "host",
          op: "continue-task",
          arg: h.taskId,
          daybreakRequestId: failure.requestId,
        });
        if (kind === "matching") expect(card?.body).toContain("EIO: i/o error, write");
        else expect(card?.body).not.toContain("EIO: i/o error, write");
        expect(opens).toBe(0);
        expect(inbox.daybreakHold(h.taskId)?.failure).toEqual(failure);
      } finally {
        await running.disposeAll();
      }
    },
  );

  it.each([false, true])(
    "records a new message as held while the failed prompt is busy=%s",
    async (busy) => {
      const { supervisor, crewmate, taskId, inbox } = await stopped();
      if (busy) {
        await supervisor.steer.steerCrewmate(taskId, "Check the retained input.");
        await settle();
      }
      const hold = inbox.holdDaybreak(taskId, { failure, sessionId: crewmate.sessionId });
      const prompts = crewmate.promptCalls.length;
      const steers = crewmate.steer.mock.calls.length;
      await expect(supervisor.steer.steerCrewmate(taskId, "Keep this message.")).resolves.toBe(
        "recorded-held",
      );
      expect(crewmate.promptCalls).toHaveLength(prompts);
      expect(crewmate.steer.mock.calls).toHaveLength(steers);
      expect(inbox.daybreakHold(taskId)).toEqual(hold);
      expect(inbox.allFor(taskId).some((row) => row.text?.includes("Keep this message."))).toBe(
        true,
      );
    },
  );
});
