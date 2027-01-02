/**
 * The per-task cost limit (INF-3112's plan, built by INF-3131;
 * docs/usage.md, "The cost limit"): a task whose spend, with everything
 * under it, reaches its limit stops at a safe point and asks on one card;
 * Allow more, No limit and Stop here each answer it, and so do the
 * captain's words. Each case drives a real CrewSupervisor through the crew
 * harness (tests/helpers/crewHarness.ts) over a real usage ledger.
 */
import { onStage } from "@shared/cards";
import { type CostLimit, DEFAULT_COST_LIMIT } from "@shared/costLimit";
import * as m from "@shared/i18n/messages.generated";
import { isPlanCritique, PLAN_CRITIQUE_ACTION } from "@shared/planCritique";
import { threadWait } from "@shared/threadWait";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { FakeSessionOptions } from "../../../tests/helpers/fakeSession";
import { reviewedFinding } from "../../../tests/helpers/findingBench";
import { heldSteerText } from "../pi/crewTools";
import { CostLimitStore } from "../storage/costLimitStore";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { UsageStore } from "../storage/usageStore";
import { seedTask } from "../tasks/seedTask";
import { costCardId } from "./costLimits";

fakeCrewTimersEachTest();

/** A crewmate that stops at a safe point when asked, as a real session waits for its running call. */
function safelyStoppingCrewmate(options: FakeSessionOptions = {}) {
  const crewmate = fakeCrewmate(options);
  const stops: (() => void)[] = [];
  crewmate.stopSafely = () =>
    new Promise((resolve) => {
      stops.push(() => {
        resolve("stopped");
        crewmate.finishPrompt();
      });
    });
  return Object.assign(crewmate, { stops });
}

function costSetup(crewmates: ReturnType<typeof fakeCrewmate>[] = []) {
  const crewmate = safelyStoppingCrewmate({
    model: { provider: "anthropic", id: "claude-opus-5-5" },
  });
  let usage: UsageStore | undefined;
  let store: CostLimitStore | undefined;
  let appLimit: CostLimit = DEFAULT_COST_LIMIT;
  const h = setup(crewmate, {
    crewmates,
    costLimits: (db) => {
      usage = new UsageStore(db);
      store = new CostLimitStore(db);
      return { store, appLimit: () => appLimit };
    },
    recordUsage: (input) => usage?.record({ ...input, at: Date.now() }),
  });
  /** One model response's priced usage, as a session reports it when a tool call ends. */
  const respond = (cost: number) =>
    crewmate.emit({
      type: "tool_end",
      taskId: "",
      callId: `call-${cost}`,
      toolName: "bash",
      usage: { input: 90_000, output: 3_000, cost },
    } as Parameters<typeof crewmate.emit>[0]);
  const resumeRows = (taskId: string) =>
    h.inbox
      .allFor(taskId)
      .filter((row) => row.facts?.kind === "turn-resumed")
      .map((row) => row.facts);
  return {
    ...h,
    crewmate,
    respond,
    resumeRows,
    setAppLimit: (next: CostLimit) => {
      appLimit = next;
    },
    store: () => store as CostLimitStore,
    usage: () => usage as UsageStore,
  };
}

async function heldTask(
  notes: readonly string[] = [],
  crewmates: ReturnType<typeof fakeCrewmate>[] = [],
) {
  const h = costSetup(crewmates);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Rewrite the importer",
    intent: intentOf("rewrite the importer"),
  });
  await tick();
  for (const title of notes)
    await h.specs[0]?.onCard?.({ title, body: "<p>A sample note.</p>", actions: [] });
  h.respond(30);
  expect(h.cards().find((card) => card.id === costCardId(taskId))).toBeUndefined();
  h.respond(21.5);
  await tick();
  return { ...h, taskId };
}

describe("CostLimits", () => {
  it("stops a task that passed its limit at a safe point and asks on one card", async () => {
    const h = await heldTask();
    const card = h.cards().find((each) => each.id === costCardId(h.taskId));
    expect(card?.title).toBe("“Rewrite the importer” passed its $50 limit");
    expect(card?.body).toContain("spent about $51.50");
    expect(card?.body).toContain("Its crewmate stopped at a safe point");
    expect(card?.actions?.map((action) => [action.label, action.default ?? false])).toEqual([
      ["Allow $50 more", true],
      ["No limit for this task", false],
      ["Stop here", false],
    ]);
    expect(h.crewmate.stops).toHaveLength(1);
    expect(h.resumeRows(h.taskId)).toEqual([{ kind: "turn-resumed", stopped: "cost-limit" }]);
    expect(h.store().hold(h.taskId)).toMatchObject({ limitUsd: 50, spentUsd: 51.5 });
    // The running call finishes, and the turn ends paused, never failed.
    h.crewmate.stops[0]?.();
    await tick();
    expect(h.supervisor.costLimits.heldBy(h.taskId)).toBeDefined();
    h.respond(1);
    await tick();
    expect(h.cards().filter((each) => each.id === costCardId(h.taskId))).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  // INF-4165 finding 2: four messages kept behind spending-limit cards were
  // each reported as "account is not answering".
  it("answers a message kept behind the limit with the limit and its card, not the account", async () => {
    const h = await heldTask();
    h.crewmate.stops[0]?.();
    await tick();
    expect(await h.supervisor.steer.steerCrewmate(h.taskId, "and the tests")).toBe("recorded-held");
    const hold = h.supervisor.facts.laneHold(h.taskId);
    expect(hold).toMatchObject({
      kind: "cost-limit",
      holder: h.taskId,
      limitUsd: 50,
      cardId: costCardId(h.taskId),
    });
    const answer = heldSteerText(h.taskId, hold);
    expect(answer).toContain("passed its $50 cost limit");
    expect(answer).toContain(costCardId(h.taskId));
    expect(answer).not.toContain("account is not answering");
    h.supervisor.cardActions.act(costCardId(h.taskId), "allow-more");
    await tick();
    expect(h.supervisor.facts.laneHold(h.taskId)).toBeUndefined();
    await h.supervisor.disposeAll();
  });

  it("raises the task's limit to $100 on Allow $50 more and carries the turn on", async () => {
    const h = await heldTask();
    h.crewmate.stops[0]?.();
    await tick();
    const prompts = h.crewmate.promptCalls.length;
    h.supervisor.cardActions.act(costCardId(h.taskId), "allow-more");
    await tick();
    expect(h.store().limitOf("task", h.taskId)).toEqual({ usd: 100 });
    expect(h.store().hold(h.taskId)).toBeUndefined();
    expect(h.cards().find((card) => card.id === costCardId(h.taskId))).toBeUndefined();
    expect(h.crewmate.promptCalls.length).toBeGreaterThan(prompts);
    expect(h.crewmate.promptCalls.at(-1)).toContain("passed its cost limit");
    await h.supervisor.disposeAll();
  });

  it("lifts the task's limit on No limit for this task", async () => {
    const h = await heldTask();
    h.crewmate.stops[0]?.();
    await tick();
    h.supervisor.cardActions.act(costCardId(h.taskId), "no-limit");
    await tick();
    expect(h.store().limitOf("task", h.taskId)).toEqual({ none: true });
    expect(h.supervisor.costLimits.heldBy(h.taskId)).toBeUndefined();
    h.respond(200);
    await tick();
    expect(h.store().hold(h.taskId)).toBeUndefined();
    await h.supervisor.disposeAll();
  });

  it("moves the task to the backlog with its work kept on Stop here", async () => {
    const h = await heldTask();
    h.crewmate.stops[0]?.();
    await tick();
    h.supervisor.cardActions.act(costCardId(h.taskId), "stop-here");
    await tick();
    expect(h.tasks.get(h.taskId)?.backlogSince).not.toBeNull();
    expect(h.tasks.get(h.taskId)?.status).toBe("active");
    expect(h.store().hold(h.taskId)).toMatchObject({ limitUsd: 50, spentUsd: 51.5 });
    expect(h.workspace.removeTaskWorktree).not.toHaveBeenCalled();
    await h.supervisor.disposeAll();
  });

  it.each(["allow-more", "no-limit"] as const)(
    "keeps a reply and Got it after Stop here until Start re-asks and %s releases them",
    async (approve) => {
      const h = await heldTask(["The importer report", "A note on the importer"]);
      try {
        const costId = costCardId(h.taskId);
        const cards = () => h.cards().filter((card) => card.id === costId);
        const replyCard = () => h.cards().find((card) => card.title === "The importer report");
        const note = replyCard();
        const ack = h.cards().find((card) => card.title === "A note on the importer");
        if (!note || !ack) throw new Error("The task did not emit both notes");
        h.crewmate.stops[0]?.();
        await tick();
        const prompts = h.crewmate.promptCalls.length;
        const reply = "Which input files does it accept?";
        h.supervisor.cardActions.act(costId, "stop-here");
        await tick();
        expect(cards()).toHaveLength(0);
        h.supervisor.cardActions.replyToCard(note.id, reply);
        await tick();
        expect(h.crewmate.promptCalls).toHaveLength(prompts);
        expect(cards()).toHaveLength(0);
        h.supervisor.pressNote(ack.id);
        await tick();
        expect(h.cards().some((card) => card.id === ack.id)).toBe(false);
        expect(h.crewmate.promptCalls).toHaveLength(prompts);
        expect(cards()).toHaveLength(0);

        const waitingCard = replyCard();
        const record = h.tasks.get(h.taskId);
        if (!waitingCard || !record) throw new Error("The stopped task lost its work");
        const held = heldSteerText(h.taskId, h.supervisor.facts.laneHold(h.taskId));
        expect(held).toContain("Start it from the backlog");
        expect(held).not.toContain(costId);
        expect(threadWait(waitingCard, h.supervisor.postures.workPosture(record))).toEqual({
          on: "cost-limit",
          next: "start",
        });
        h.supervisor.hostOps.startFromBacklog(record, "captain");
        await tick();
        expect(cards()).toHaveLength(1);
        expect(h.crewmate.promptCalls).toHaveLength(prompts);
        h.supervisor.cardActions.act(costId, approve);
        await tick();
        expect(h.store().hold(h.taskId)).toBeUndefined();
        expect(cards()).toHaveLength(0);
        expect(h.crewmate.promptCalls).toHaveLength(prompts + 1);
        expect(h.crewmate.promptCalls.at(-1)).toContain(reply);
        expect(h.crewmate.promptCalls.at(-1)).toContain("pressed Got it");
        expect(h.crewmate.promptCalls.at(-1)).toContain("the captain let it go on");
      } finally {
        await h.supervisor.disposeAll();
      }
    },
  );

  it("asks on the parent hold once when its stopped part and parent start", async () => {
    const h = await heldTask();
    try {
      const part = seedTask(h.tasks, {
        id: "part",
        title: "Importer tests",
        status: "idle",
        parentId: h.taskId,
      });
      const costId = costCardId(h.taskId);
      h.crewmate.stops[0]?.();
      await tick();
      h.supervisor.cardActions.act(costId, "stop-here");
      await tick();
      const stoppedPart = h.tasks.get(part.id);
      const stoppedParent = h.tasks.get(h.taskId);
      if (!stoppedPart || !stoppedParent) throw new Error("The stopped family lost its work");
      expect(stoppedPart.backlogSince).not.toBeNull();
      expect(stoppedParent.backlogSince).not.toBeNull();
      const prompts = h.crewmate.promptCalls.length;
      h.supervisor.hostOps.startFromBacklog(stoppedPart, "captain");
      await tick();
      const card = h.cards().find((card) => card.id === costId);
      expect(card?.taskId).toBe(h.taskId);
      h.supervisor.hostOps.startFromBacklog(stoppedParent, "firstmate");
      await tick();
      expect(h.cards().filter((card) => card.id.startsWith("card-cost-"))).toEqual([card]);
      expect(h.crewmate.promptCalls).toHaveLength(prompts);
    } finally {
      await h.supervisor.disposeAll();
    }
  });

  it.each(["sweep", "captain", "firstmate"] as const)(
    "keeps a never-started part queued under its parent's cost hold on %s and starts it once after Allow more",
    async (source) => {
      const partCrewmate = fakeCrewmate({ sessionId: "part-session" });
      const h = await heldTask([], [partCrewmate]);
      try {
        if (source === "firstmate") {
          h.supervisor.setFirstmateHooks({
            notifyOp: (wake, origin, ref) =>
              h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
            firstmateCannotAnswer: () => undefined,
            retryConverse: vi.fn(),
          });
        }
        const part = seedTask(h.tasks, {
          id: "queued-part",
          title: "Importer tests",
          status: "queued",
          parentId: h.taskId,
          intent: intentOf("test the importer"),
          startPolicy: source === "sweep" ? "when-ready" : "on-request",
        });
        const costId = costCardId(h.taskId);
        h.crewmate.stops[0]?.();
        await tick();
        h.supervisor.cardActions.act(costId, "stop-here");
        await tick();
        const count = h.crewmate.promptCalls.length;
        if (source === "sweep") {
          h.tasks.starts.recordGo(part.id, "captain", { text: "Run the importer tests." }, false);
          await h.supervisor.starts.dispatchQueuedTask(part.id);
        } else {
          await h.supervisor.starts.startQueuedNow(part.id, {
            audience: source === "captain" ? "captain" : "tool",
            direct: true,
          });
        }
        await tick();
        expect(h.tasks.get(part.id)?.status).toBe("open");
        expect(h.crewmate.promptCalls).toHaveLength(count);
        expect(partCrewmate.promptCalls).toHaveLength(0);
        expect(h.cards().filter((card) => card.id === costId)).toHaveLength(
          source === "sweep" ? 0 : 1,
        );
        if (source === "sweep") {
          h.supervisor.costLimits.reask(h.taskId);
          await tick();
        }
        h.supervisor.cardActions.act(costId, "allow-more");
        await tick();
        expect(h.tasks.get(part.id)?.status).toBe("active");
        expect(partCrewmate.promptCalls).toHaveLength(1);
        if (source === "firstmate") {
          const readyWakes = h.inbox
            .allFor(FIRSTMATE_RECIPIENT)
            .filter((row) => row.facts?.kind === "ready-start");
          expect(readyWakes).toHaveLength(0);
        }
      } finally {
        await h.supervisor.disposeAll();
      }
    },
  );

  it("clears both pendingStarts and startAttempt when a waiting Start hits a standing cost hold", async () => {
    const h = await heldTask();
    try {
      h.supervisor.setFirstmateHooks({
        notifyOp: (wake, origin, ref) =>
          h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
        firstmateCannotAnswer: () => undefined,
        retryConverse: vi.fn(),
      });
      const part = seedTask(h.tasks, {
        id: "waiting-part",
        title: "Importer tests",
        status: "queued",
        parentId: h.taskId,
        intent: intentOf("test the importer"),
        startPolicy: "on-request",
      });
      const costId = costCardId(h.taskId);
      h.crewmate.stops[0]?.();
      await tick();
      h.supervisor.cardActions.act(costId, "stop-here");
      await tick();

      expect(h.supervisor.hostOps.askFirstmateFirst(part)).toBe(true);
      expect(h.supervisor.hostOps.pendingStarts.has(part.id)).toBe(true);
      expect(h.tasks.starts.startAttemptOf(part.id)).toBeDefined();

      const answer = await h.supervisor.starts.startQueuedNow(part.id, { audience: "tool" });
      await tick();
      expect(answer).toContain("cost limit");
      expect(h.supervisor.hostOps.pendingStarts.has(part.id)).toBe(false);
      expect(h.tasks.starts.startAttemptOf(part.id)).toBeUndefined();
      const updated = h.tasks.get(part.id);
      if (!updated) throw new Error("expected queued part");
      expect(h.supervisor.hostOps.startRefusal(updated, "captain")).toBeUndefined();
      expect(h.cards().filter((card) => card.id === costId)).toHaveLength(1);
    } finally {
      await h.supervisor.disposeAll();
    }
  });

  it("checks the current Settings limit on reask: shows an updated limit when still passed and releases when raised past spend", async () => {
    const h = await heldTask();
    try {
      const costId = costCardId(h.taskId);
      h.crewmate.stops[0]?.();
      await tick();
      h.supervisor.cardActions.act(costId, "stop-here");
      await tick();
      const stopped = h.tasks.get(h.taskId);
      if (!stopped) throw new Error("expected stopped task");
      const prompts = h.crewmate.promptCalls.length;

      // Raised slightly in Settings, still below the $51.50 spent: card names the new $51 limit.
      h.setAppLimit({ usd: 51 });
      h.supervisor.hostOps.startFromBacklog(stopped, "captain");
      await tick();
      const reopened = h.cards().find((card) => card.id === costId);
      expect(reopened?.title).toContain("$51");
      expect(h.store().hold(h.taskId)?.limitUsd).toBe(51);
      expect(h.crewmate.promptCalls).toHaveLength(prompts);

      // Stop here again, then raise Settings limit past the $51.50 spent: Start releases the hold and resumes.
      h.supervisor.cardActions.act(costId, "stop-here");
      await tick();
      h.setAppLimit({ usd: 100 });
      const stoppedAgain = h.tasks.get(h.taskId);
      if (!stoppedAgain) throw new Error("expected stopped task");
      h.supervisor.hostOps.startFromBacklog(stoppedAgain, "captain");
      await tick();
      expect(h.store().hold(h.taskId)).toBeUndefined();
      expect(h.cards().filter((card) => card.id === costId)).toHaveLength(0);
      expect(h.tasks.get(h.taskId)?.backlogSince).toBeNull();
      await endTurn(h.crewmate, h.taskId, "Resumed after raising the limit.");
      await tick();
      expect(h.crewmate.promptCalls).toHaveLength(prompts + 1);
    } finally {
      await h.supervisor.disposeAll();
    }
  });

  it("checks the standing cost hold on Start now (start-anyway) for a room-waiting child part", async () => {
    const partCrewmate = fakeCrewmate({ sessionId: "part-anyway-session" });
    const h = await heldTask([], [partCrewmate]);
    try {
      const part = seedTask(h.tasks, {
        id: "room-wait-part",
        title: "Importer tests",
        status: "queued",
        parentId: h.taskId,
        intent: intentOf("test the importer"),
        startPolicy: "when-ready",
        shape: {
          kind: "implement",
          placement_wait: {
            kind: "room",
            words: "Waiting for room",
            start_now: { computer: "this Mac", short: "critical" },
          },
        },
      });
      const costId = costCardId(h.taskId);
      h.crewmate.stops[0]?.();
      await tick();
      h.supervisor.cardActions.act(costId, "stop-here");
      await tick();
      expect(h.cards().filter((card) => card.id === costId)).toHaveLength(0);

      // Still past the limit: Start now reopens the cost card, starts no turn, and leaves the part queued.
      expect(h.supervisor.hostOps.runTaskOp(part.id, "start-anyway")).toBeUndefined();
      await tick();
      expect(h.cards().filter((card) => card.id === costId)).toHaveLength(1);
      expect(partCrewmate.promptCalls).toHaveLength(0);
      expect(h.tasks.get(part.id)?.status).toBe("open");

      // Stop here again, raise Settings limit past spend, then Start now: releases hold and starts the part.
      h.supervisor.cardActions.act(costId, "stop-here");
      await tick();
      h.setAppLimit({ usd: 100 });
      expect(h.supervisor.hostOps.runTaskOp(part.id, "start-anyway")).toBeUndefined();
      await tick();
      expect(h.store().hold(h.taskId)).toBeUndefined();
      expect(h.cards().filter((card) => card.id === costId)).toHaveLength(0);
      expect(h.tasks.get(part.id)?.status).toBe("active");
      expect(partCrewmate.promptCalls).toHaveLength(1);
    } finally {
      await h.supervisor.disposeAll();
    }
  });

  it("sends a directly started part's brief once, only after Allow more", async () => {
    const reviewer = fakeCrewmate({ sessionId: "review-session" });
    const h = await heldTask([], [reviewer]);
    try {
      h.crewmate.stops[0]?.();
      await tick();
      const part = seedTask(h.tasks, {
        id: "review",
        title: "Review the importer",
        status: "idle",
        parentId: h.taskId,
      });
      const brief = "Check which input formats the importer supports.";
      await h.supervisor.starts.startTask({
        taskId: part.id,
        title: part.title,
        brief,
        repoId: null,
        routed: undefined,
        fresh: true,
      });
      await tick();
      expect(reviewer.promptCalls).toHaveLength(0);
      expect(h.inbox.pending(part.id)).toHaveLength(1);

      h.supervisor.cardActions.act(costCardId(h.taskId), "allow-more");
      await tick();
      expect(reviewer.promptCalls).toEqual([expect.stringContaining(brief)]);
      reviewer.finishPrompt();
      await tick();
      expect(h.inbox.pending(part.id)).toHaveLength(0);
      expect(reviewer.promptCalls).toHaveLength(1);
    } finally {
      await h.supervisor.disposeAll();
    }
  });

  it("lets the captain's words set another amount, which lifts a hold it now clears", async () => {
    const h = await heldTask();
    h.crewmate.stops[0]?.();
    await tick();
    h.supervisor.costLimits.setTaskLimit(h.taskId, { usd: 51 });
    expect(h.store().hold(h.taskId)).toBeDefined();
    h.supervisor.costLimits.setTaskLimit(h.taskId, { usd: 75 });
    await tick();
    expect(h.store().hold(h.taskId)).toBeUndefined();
    expect(h.cards().find((card) => card.id === costCardId(h.taskId))).toBeUndefined();
    await h.supervisor.disposeAll();
  });

  // The usage ledger's request marks (docs/usage.md, "What a request was"):
  // a request Observe alone records was never an accounting record, so it
  // is no response a cost limit is met at.
  it("checks no limit for a request only Observe records, and checks at the next priced response", async () => {
    const h = costSetup();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Rewrite the importer",
      intent: intentOf("rewrite the importer"),
    });
    await tick();
    // Spend over the limit that no response has met yet.
    h.usage().record({ taskId, at: Date.now(), usage: { input: 1, output: 1, cost: 51 } });
    h.crewmate.emit({
      type: "turn_end",
      taskId: "",
      observed: { request: { kind: "turn" } },
    } as Parameters<typeof h.crewmate.emit>[0]);
    await tick();
    expect(h.store().hold(taskId)).toBeUndefined();
    expect(
      h
        .usage()
        .requestsOf(taskId, 1)
        ?.kinds.map(({ kind }) => kind),
    ).toEqual(["turn", "unmarked"]);
    h.respond(1);
    await tick();
    expect(h.store().hold(taskId)).toMatchObject({ limitUsd: 50, spentUsd: 52 });
    await h.supervisor.disposeAll();
  });

  it("counts a part's spend against the task it sits under", async () => {
    const h = costSetup();
    const { taskId } = await h.supervisor.intake.commission({
      title: "Ship the importer",
      intent: intentOf("ship the importer"),
    });
    await tick();
    h.tasks.create({
      id: "part-1",
      kind: "work",
      title: "Importer tests",
      prompt: "",
      repoId: null,
      parentId: taskId,
      status: "open",
      actor: "host",
    });
    h.respond(40);
    h.usage().record({
      taskId: "part-1",
      usage: { input: 10_000, output: 900, cost: 12 },
      at: Date.now(),
    });
    h.supervisor.costLimits.recorded("part-1");
    await tick();
    expect(h.store().hold(taskId)).toMatchObject({ spentUsd: 52 });
    expect(h.supervisor.costLimits.heldBy("part-1")?.taskId).toBe(taskId);
    await h.supervisor.disposeAll();
  });

  // Accepted session-audit finding 1: one spending answer covers the task's parts.
  it.each(["allow-more", "no-limit"] as const)(
    "applies the parent's %s answer to a part instead of asking twice",
    async (answer) => {
      const h = costSetup();
      h.tasks.create({
        id: "plan",
        kind: "work",
        title: "Ship the importer",
        prompt: "",
        repoId: null,
        status: "open",
        actor: "host",
      });
      const part = h.tasks.create({
        id: "part",
        kind: "work",
        title: "Importer tests",
        prompt: "",
        repoId: null,
        parentId: "plan",
        status: "open",
        actor: "host",
      });
      h.usage().record({
        taskId: "part",
        usage: { input: 90_000, output: 3_000, cost: 51.42 },
        at: Date.now(),
      });
      h.supervisor.costLimits.recorded("part");
      await tick();
      const card = h.cards().find((each) => each.id === costCardId("plan"));
      expect(card?.body).toContain("Work under this task stops at a safe point");
      expect(card?.body).not.toContain("Its crewmate stopped");
      expect(h.store().hold("plan")).toBeDefined();
      h.supervisor.cardActions.act(costCardId("plan"), answer);
      await tick();
      h.supervisor.costLimits.recorded("part");
      expect(h.supervisor.costLimits.limitFor(part)?.limit).toEqual(
        answer === "allow-more" ? { usd: 100 } : { none: true },
      );
      expect(h.store().hold("plan")).toBeUndefined();
      expect(h.store().hold("part")).toBeUndefined();
      expect(h.cards().filter((each) => each.id.startsWith("card-cost-"))).toHaveLength(0);
      if (answer === "allow-more") {
        h.usage().record({
          taskId: "part",
          usage: { input: 90_000, output: 3_000, cost: 51.42 },
          at: Date.now(),
        });
        h.supervisor.costLimits.recorded("part");
        expect(h.store().hold("plan")?.limitUsd).toBe(100);
        expect(h.store().hold("part")).toBeUndefined();
      }
      await h.supervisor.disposeAll();
    },
  );

  it("releases a part's existing hold when the nearest answer above it now clears it", async () => {
    const h = costSetup();
    h.tasks.create({
      id: "plan",
      kind: "work",
      title: "Ship the importer",
      prompt: "",
      repoId: null,
      status: "open",
      actor: "host",
    });
    const part = h.tasks.create({
      id: "part",
      kind: "work",
      title: "Importer tests",
      prompt: "",
      repoId: null,
      parentId: "plan",
      status: "open",
      actor: "host",
    });
    h.supervisor.costLimits.setTaskLimit("plan", { none: true });
    h.supervisor.costLimits.setTaskLimit("part", { usd: 50 });
    h.usage().record({
      taskId: "part",
      usage: { input: 90_000, output: 3_000, cost: 51.42 },
      at: Date.now(),
    });
    h.supervisor.costLimits.recorded("part");
    expect(h.store().hold("part")).toBeDefined();
    // A part's explicit answer still wins over a changed parent's answer.
    h.supervisor.costLimits.setTaskLimit("plan", { usd: 100 });
    expect(h.store().hold("part")).toBeDefined();
    h.supervisor.costLimits.setTaskLimit("part", null);
    await tick();
    expect(h.store().hold("part")).toBeUndefined();
    expect(h.supervisor.costLimits.limitFor(part)?.limit).toEqual({ usd: 100 });
    await h.supervisor.disposeAll();
  });

  it("falls back to project then app only when no task above has answered", async () => {
    const h = costSetup();
    const plan = h.tasks.create({
      id: "plan",
      kind: "work",
      title: "Ship the importer",
      prompt: "",
      repoId: "repo-fm",
      status: "open",
      actor: "host",
    });
    const part = h.tasks.create({
      id: "part",
      kind: "work",
      title: "Importer tests",
      prompt: "",
      repoId: "repo-fm",
      parentId: plan.id,
      status: "open",
      actor: "host",
    });
    expect(h.supervisor.costLimits.limitFor(part)).toEqual({
      limit: DEFAULT_COST_LIMIT,
      source: "app",
    });
    h.store().setLimit("project", "repo-fm", { usd: 75 }, Date.now());
    expect(h.supervisor.costLimits.limitFor(part)).toEqual({
      limit: { usd: 75 },
      source: "project",
    });
    h.supervisor.costLimits.setTaskLimit(plan.id, { none: true });
    expect(h.supervisor.costLimits.limitFor(part)).toEqual({
      limit: { none: true },
      source: "task",
    });
    h.supervisor.costLimits.setTaskLimit(plan.id, null);
    expect(h.supervisor.costLimits.limitFor(part)).toEqual({
      limit: { usd: 75 },
      source: "project",
    });
    await h.supervisor.disposeAll();
  });

  it("takes down an old inherited-default hold after an answer above it", async () => {
    const h = costSetup();
    const plan = h.tasks.create({
      id: "plan",
      kind: "work",
      title: "Ship the importer",
      prompt: "",
      repoId: null,
      status: "open",
      actor: "host",
    });
    const part = h.tasks.create({
      id: "part",
      kind: "work",
      title: "Importer tests",
      prompt: "",
      repoId: null,
      parentId: plan.id,
      status: "open",
      actor: "host",
    });
    // A saved hold from before the parent answered: it used the old app default.
    h.store().placeHold({ taskId: part.id, limitUsd: 50, spentUsd: 51.42, at: Date.now() });
    h.usage().record({
      taskId: part.id,
      usage: { input: 90_000, output: 3_000, cost: 51.42 },
      at: Date.now(),
    });
    h.supervisor.costLimits.setTaskLimit(plan.id, { usd: 100 });
    await tick();
    expect(h.supervisor.costLimits.heldBy(part.id)).toBeUndefined();
    expect(h.supervisor.costLimits.limitFor(part)?.limit).toEqual({ usd: 100 });
    await h.supervisor.disposeAll();
  });

  // INF-13256 piece 2 (#526): a version whose program closed itself left its
  // cost card up, every choice refused, and the next launch restores it.
  it("takes down at launch the cost card and hold a closed task kept, never an open task's", async () => {
    const h = await heldTask();
    h.crewmate.stops[0]?.();
    await tick();
    h.supervisor.costLimits.clearClosed();
    expect(h.supervisor.cards.shown(costCardId(h.taskId))).toBeDefined();
    expect(h.store().hold(h.taskId)).toBeDefined();

    // The close that skipped the card's retirement, as a program's own close did.
    h.tasks.close(h.taskId, {
      status: "done",
      reason: "finished",
      actor: "host",
      text: "its script finished",
    });
    await h.supervisor.disposeAll();
    const next = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      vi.fn(async () => fakeCrewmate()),
      {
        tasks: h.tasks,
        cardStore: h.cardStore,
        inbox: h.inbox,
        repos: h.repos,
        costLimits: { store: h.store(), appLimit: () => DEFAULT_COST_LIMIT },
      },
    );
    expect(next.cards.shown(costCardId(h.taskId))).toBeDefined();
    next.costLimits.clearClosed();
    expect(next.cards.shown(costCardId(h.taskId))).toBeUndefined();
    expect(h.cardStore.listOpen().map((card) => card.id)).not.toContain(costCardId(h.taskId));
    expect(h.store().hold(h.taskId)).toBeUndefined();
    await next.disposeAll();
  });

  // INF-13256 piece 3: the cost card has no Decline, so the first mate's
  // refusal names what answers it from the captain's words instead.
  it("refuses the first mate's close of a cost card, naming the limit that answers it", async () => {
    const h = await heldTask();
    expect(() => h.supervisor.cards.close(costCardId(h.taskId), { kind: "firstmate" })).toThrow(
      /cost-limit card[\s\S]*infinitary-task-axi update cost_limit/,
    );
    expect(() => h.supervisor.cards.close(costCardId(h.taskId), { kind: "firstmate" })).not.toThrow(
      /Decline/,
    );
    await h.supervisor.disposeAll();
  });

  it("keeps the plan card on the stack and re-asks on the cost card when Critique is pressed after Stop here", async () => {
    const critic = fakeCrewmate();
    const h = costSetup([critic]);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Plan the importer",
      intent: {
        ...intentOf("plan the importer"),
        constraints: [{ kind: "read-only" }],
      },
      shape: { kind: "plan" },
    });
    await tick();
    await h.specs[0]?.onCard?.({
      id: "importer-plan",
      title: "Plan: build the importer",
      body: "<p>Build the importer.</p>",
      planParts: [
        {
          id: "build-importer",
          title: "Build the importer",
          goal: "Build the importer.",
          kind: "implement" as const,
          needs: [],
        },
      ],
      actions: [],
    } as never);
    await endTurn(h.crewmate, taskId, "The plan is up.");
    await tick();
    h.respond(51.42);
    await tick();
    h.crewmate.stops[0]?.();
    await tick();
    h.supervisor.cardActions.act(costCardId(taskId), "stop-here");
    await tick();

    const planCard = h
      .cards()
      .find((card) => card.taskId === taskId && card.id !== costCardId(taskId));
    if (!planCard) throw new Error("expected plan card on stack");
    expect(onStage(planCard)).toBe(true);

    expect(() =>
      h.supervisor.cardActions.act(planCard.id, PLAN_CRITIQUE_ACTION, "chrome", {
        answers: [
          { name: "anything_else", values: [], changed: true, written: "Check edge cases" },
        ],
      }),
    ).toThrow(m.cardPlanCritiqueCostLimit());
    await tick();

    const afterPlan = h.supervisor.cards.snapshot().find((card) => card.id === planCard.id);
    if (!afterPlan) throw new Error("expected plan card after Critique press");
    expect(onStage(afterPlan)).toBe(true);
    expect(h.tasks.get(taskId)?.delivery?.planCritique?.run).toBeUndefined();
    expect(h.cards().filter((card) => card.id === costCardId(taskId))).toHaveLength(1);
    expect(
      h.tasks.graph.children(taskId).filter((child) => isPlanCritique(child.shape)),
    ).toHaveLength(0);
    expect(critic.promptCalls).toHaveLength(0);
    await h.supervisor.disposeAll();
  });

  it("keeps the finding card on the stack and re-asks on the cost card when Advise is pressed after Stop here", async () => {
    let usage: UsageStore | undefined;
    let store: CostLimitStore | undefined;
    const advisor = fakeCrewmate({ sessionId: "advice-session" });
    const h = await reviewedFinding({
      advisers: [advisor],
      extras: {
        costLimits: (db) => {
          usage = new UsageStore(db);
          store = new CostLimitStore(db);
          return { store, appLimit: () => DEFAULT_COST_LIMIT };
        },
        recordUsage: (input) => usage?.record({ ...input, at: Date.now() }),
      },
    });
    try {
      usage?.record({
        taskId: h.builderId,
        usage: { input: 90_000, output: 3_000, cost: 51.42 },
        at: Date.now(),
      });
      h.supervisor.costLimits.recorded(h.builderId);
      await tick();
      h.supervisor.cardActions.act(costCardId(h.builderId), "stop-here");
      await tick();

      expect(h.stacked()).toBe(true);
      expect(() => h.press("Check the second option")).toThrow(m.cardReviewAdviceCostLimit());
      await tick();

      expect(h.stacked()).toBe(true);
      expect(
        h.tasks.get(h.builderId)?.delivery?.reviewAdvice?.find((entry) => entry.cardId === h.cardId)
          ?.run,
      ).toBeUndefined();
      expect(h.cards().filter((card) => card.id === costCardId(h.builderId))).toHaveLength(1);
      expect(h.advices()).toHaveLength(0);
      expect(advisor.promptCalls).toHaveLength(0);
    } finally {
      await h.supervisor.disposeAll();
    }
  });
});
