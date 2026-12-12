/**
 * A crewmate whose fresh conversation overflows the model's context too
 * (a user report: a task stayed stuck for good after its second "This
 * request exceeds the context window", every wake failed the same way, and
 * only a replacement task got it going). The expected behavior: its next
 * wake opens a new conversation instead of sending into the full one, the
 * first mate can restart it with update_task unstick restart, and the words
 * the first mate and the captain read say the conversation is replaced.
 * Each case drives a real CrewSupervisor through the crew harness.
 */
import { describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
} from "../../../tests/helpers/crewHarness";
import {
  idleLadderHarness,
  minutes,
  settle,
  wakesThroughInbox,
} from "../../../tests/helpers/idleLadderHarness";
import { SUPERVISOR_STEER } from "./crewRuntime";

fakeCrewTimersEachTest();

/** The refusal the report saw on each failed turn, as a custom connection words it. */
const OVERFLOW = "This request exceeds the context window. Shorten it before trying again.";

/** One turn ending as Pi ends it after its own overflow compact-and-retry failed. */
async function overflow(crewmate: FakeCrewmate, taskId: string): Promise<void> {
  crewmate.emit({ type: "turn_failed", taskId, error: OVERFLOW, contextOverflow: true });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await settle();
  await vi.advanceTimersByTimeAsync(80);
}

/** Every turn and steer a conversation was handed. */
const heard = (crewmate: FakeCrewmate) =>
  crewmate.promptCalls.length + crewmate.steer.mock.calls.length;

describe("a crewmate whose fresh conversation overflows too", () => {
  const { clock, clockedSetup } = idleLadderHarness();

  /** The report's state: the first overflow recovered, the fresh conversation's first turn overflowed. */
  async function twiceOverflowed() {
    const first = fakeCrewmate();
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const third = fakeCrewmate({
      sessionId: "s3",
      resume: { backend: "pi", sessionFile: "/tmp/s3.jsonl" },
    });
    const h = wakesThroughInbox(clockedSetup(first, { crewmates: [fresh, third] }));
    const { taskId } = await h.supervisor.intake.commission({
      title: "Read the big logs",
      intent: intentOf("read every log part and report"),
    });
    await vi.waitFor(() => expect(first.promptCalls).toHaveLength(1));
    await overflow(first, taskId);
    await vi.waitFor(() => expect(fresh.promptCalls).toHaveLength(1));
    await overflow(fresh, taskId);
    const overflowWakes = () => h.ops.filter((line) => line.includes(OVERFLOW));
    return { ...h, first, fresh, third, taskId, overflowWakes };
  }

  /** The wake went to a third conversation that opened fresh, and none into the full one. */
  async function openedThird(h: Awaited<ReturnType<typeof twiceOverflowed>>, before: number) {
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(3));
    const opened = h.sessionSpecs[2]?.shape;
    expect(opened?.turns === "rolling" && opened.record.resume).toBeUndefined();
    await vi.waitFor(() => expect(h.third.promptCalls).toHaveLength(1));
    expect(heard(h.fresh)).toBe(before);
    expect(h.fresh.dispose).toHaveBeenCalled();
  }

  it("tells the first mate its conversation is replaced, with the restart it can use", async () => {
    const h = await twiceOverflowed();
    const told = h.overflowWakes();
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("new conversation");
    expect(told[0]).toContain("unstick restart");
    expect(told[0]).not.toContain("you can retry");
  });

  it("opens a new conversation for a check result instead of sending into the full one", async () => {
    const h = await twiceOverflowed();
    const before = heard(h.fresh);
    await h.supervisor.steer.steerInternal(h.taskId, "Checks passed.", SUPERVISOR_STEER);
    await settle();
    await openedThird(h, before);
    expect(h.third.promptCalls[0]).toContain("Checks passed.");
    expect(h.overflowWakes()).toHaveLength(1);
  });

  it("opens a new conversation for a background job's result", async () => {
    const h = await twiceOverflowed();
    const before = heard(h.fresh);
    h.supervisor.watch.deliverJobResult(h.taskId, "[job] the background wait ended");
    await settle();
    await openedThird(h, before);
    expect(h.third.promptCalls[0]).toContain("the background wait ended");
  });

  it("opens a new conversation for the captain's reply under a crewmate card", async () => {
    const h = await twiceOverflowed();
    h.supervisor.cards.put({
      id: "card-which-folder",
      taskId: h.taskId,
      author: "crewmate",
      title: "Which log folder should the report cover?",
      body: "<p>The first folder, or both.</p>",
      meta: "crew",
      status: "ready",
      priority: 10,
      createdAt: Date.now(),
      actions: [
        { id: "both", label: "Both folders", default: true },
        { id: "first", label: "The first folder" },
      ],
    });
    await settle();
    const before = heard(h.fresh);
    h.supervisor.cardActions.replyToCard("card-which-folder", "Why not just the first?");
    await settle();
    await openedThird(h, before);
    expect(h.third.promptCalls[0]).toContain("Why not just the first?");
  });

  it("opens a new conversation for the captain's answer on a crewmate card", async () => {
    const h = await twiceOverflowed();
    h.supervisor.cards.put({
      id: "card-which-folder",
      taskId: h.taskId,
      author: "crewmate",
      title: "Which log folder should the report cover?",
      body: "<p>The first folder, or both.</p>",
      meta: "crew",
      status: "ready",
      priority: 10,
      createdAt: Date.now(),
      actions: [
        { id: "both", label: "Both folders", default: true },
        { id: "first", label: "The first folder" },
      ],
    });
    await settle();
    const before = heard(h.fresh);
    h.supervisor.cardActions.act("card-which-folder", "both");
    await settle();
    await openedThird(h, before);
  });

  it("says on the stall card that the conversation is replaced, and its Nudge opens a new one", async () => {
    const h = await twiceOverflowed();
    const idleSince = h.tasks.get(h.taskId)?.idleSince ?? clock.now;
    for (const step of [10, 20, 50, 80]) {
      clock.now = idleSince + minutes(step);
      h.supervisor.watch.reconcileIdle(clock.now);
      await settle();
      await vi.advanceTimersByTimeAsync(80);
    }
    const stall = h.supervisor.cards.get(`card-stall-${h.taskId}`);
    expect(stall?.body).toContain("the conversation grew too long for the model");
    expect(stall?.body).toContain("new conversation");
    expect(stall?.body).not.toContain("try again");
    const before = heard(h.fresh);
    h.supervisor.cardActions.act(`card-stall-${h.taskId}`, "nudge");
    await settle();
    await openedThird(h, before);
  });

  it("lets the first mate restart it with update_task unstick restart", async () => {
    const h = await twiceOverflowed();
    const before = heard(h.fresh);
    const answer = await h.supervisor.turns.unstick(h.taskId, "restart");
    expect(answer.ok).toBe(true);
    await openedThird(h, before);
  });
});

/**
 * A summary that failed on every attempt (the ask: a Codex conversation whose
 * summary request kept losing its connection started the same round again):
 * the conversation is marked full, as an overflowing one is.
 */
describe("a crewmate whose summary failed on every attempt", () => {
  const { clockedSetup } = idleLadderHarness();
  const call = { callId: "t:compaction", toolName: "compact_context" };

  async function summaryFailed({ reopens = false } = {}) {
    const first = fakeCrewmate();
    // The same saved conversation, as a release followed by a wake opens it.
    const reopened = fakeCrewmate();
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const crewmates = reopens ? [reopened, fresh] : [fresh];
    const h = wakesThroughInbox(clockedSetup(first, { crewmates }));
    const { taskId } = await h.supervisor.intake.commission({
      title: "Read the big logs",
      intent: intentOf("read every log part and report"),
    });
    await vi.waitFor(() => expect(first.promptCalls).toHaveLength(1));
    first.emit({ type: "tool_start", taskId, ...call });
    first.emit({ type: "tool_end", taskId, ...call, isError: true, attemptsSpent: true });
    const endTurn = async () => {
      first.emit({ type: "turn_end", taskId });
      first.finishPrompt();
      await settle();
      await vi.advanceTimersByTimeAsync(80);
    };
    return { ...h, first, reopened, fresh, taskId, endTurn };
  }

  it.each([
    {
      wake: "its next wake",
      run: (h: Awaited<ReturnType<typeof summaryFailed>>) =>
        h.supervisor.steer.steerInternal(h.taskId, "Checks passed.", SUPERVISOR_STEER),
    },
    {
      wake: "the inbox sweep of a queued wake",
      run: (h: Awaited<ReturnType<typeof summaryFailed>>) => {
        h.inbox.enqueue(h.taskId, "Checks passed.");
        return h.supervisor.watch.sweepTaskLane(h.taskId, Date.now());
      },
    },
    {
      wake: "unstick restart",
      run: (h: Awaited<ReturnType<typeof summaryFailed>>) =>
        h.supervisor.turns.unstick(h.taskId, "restart"),
    },
  ])("still replaces a released conversation at $wake", async ({ run }) => {
    const h = await summaryFailed({ reopens: true });
    await h.endTurn();
    expect(await h.supervisor.sessions.releaseConversation(h.taskId)).toBe(true);
    await run(h);
    await settle();
    // A wake reopens the old transcript and replaces it; a restart opens the new one directly.
    const later = () => [...h.reopened.promptCalls, ...h.fresh.promptCalls];
    await vi.waitFor(() => expect(later()).toHaveLength(1));
    expect(later()[0]).toContain("your earlier conversation was full");
  });

  // The review: a queued captain message brings the full builder back over the repair the
  // record names (`openChoice`), and must not be sent into it.
  it("sends a queued message to the replacement when the lane opens the full builder", async () => {
    const h = await summaryFailed({ reopens: true });
    await h.endTurn();
    const builder = h.tasks.get(h.taskId)?.sessionFile as string;
    expect(await h.supervisor.sessions.releaseConversation(h.taskId)).toBe(true);
    const repair = "/tmp/repair.jsonl";
    h.tasks.placement.recordConversation(h.taskId, { sessionFile: repair });
    h.tasks.turns.setConversations(h.taskId, {
      builder: { token: builder },
      repair: { token: repair, level: { model: { provider: "p", id: "m" }, thinkingLevel: "low" } },
      lastWorked: "repair",
      next: "builder",
    });
    h.inbox.enqueue(h.taskId, "Why not just the first?");
    await h.supervisor.watch.sweepTaskLane(h.taskId, Date.now());
    await settle();
    await vi.waitFor(() => expect(h.fresh.promptCalls).toHaveLength(1));
    expect(h.fresh.promptCalls[0]).toContain("Why not just the first?");
    expect(heard(h.reopened)).toBe(0);
  });

  // The review: recovery must not change a closed record.
  it.each([
    { session: "released", release: true },
    { session: "still held", release: false },
  ])("refuses to restart a closed task whose session was $session", async ({ release }) => {
    const h = await summaryFailed();
    await h.endTurn();
    if (release) await h.supervisor.sessions.releaseConversation(h.taskId);
    h.tasks.close(h.taskId, { status: "done", reason: "merged", actor: "host" });
    const written = h.tasks.timeline(h.taskId).length;
    const answer = await h.supervisor.turns.unstick(h.taskId, "restart");
    expect(answer).toMatchObject({ ok: false, text: expect.stringContaining("is closed") });
    expect(h.tasks.timeline(h.taskId)).toHaveLength(written);
    expect(h.inbox.allFor(h.taskId)).toEqual([]);
    expect(h.fresh.promptCalls).toHaveLength(0);
  });

  it("opens a new conversation at its next wake", async () => {
    const h = await summaryFailed();
    await h.endTurn();
    const before = heard(h.first);
    await h.supervisor.steer.steerInternal(h.taskId, "Checks passed.", SUPERVISOR_STEER);
    await settle();
    await vi.waitFor(() => expect(h.fresh.promptCalls).toHaveLength(1));
    expect(h.fresh.promptCalls[0]).toContain("Checks passed.");
    expect(heard(h.first)).toBe(before);
  });

  it("lets the first mate restart it with update_task unstick restart", async () => {
    const h = await summaryFailed();
    await h.endTurn();
    const answer = await h.supervisor.turns.unstick(h.taskId, "restart");
    expect(answer.ok).toBe(true);
    await vi.waitFor(() => expect(h.fresh.promptCalls).toHaveLength(1));
  });

  it("keeps the conversation when a later summary of it goes through", async () => {
    const h = await summaryFailed();
    h.first.emit({ type: "context_compacted" });
    await h.endTurn();
    await h.supervisor.steer.steerInternal(h.taskId, "Checks passed.", SUPERVISOR_STEER);
    await settle();
    await vi.waitFor(() => expect(h.first.promptCalls).toHaveLength(2));
    expect(h.fresh.promptCalls).toHaveLength(0);
  });
});
