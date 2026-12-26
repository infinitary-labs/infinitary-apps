/**
 * A quiet turn in a new conversation (docs/report-sort.md, "The quiet look"
 * and "The priority notice"), from outside report #2004 and its approved
 * plan's part keep-hold: "a turn that reads only the app's quiet look or a
 * priority notice leaves the task as it was even when a conversation-restart
 * row rides it". The conversation is reopened as after an app update, by the
 * supervisor's own open, which queues the restart's reason itself.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
} from "../../../tests/helpers/crewHarness";
import {
  failTurn,
  idleLadderHarness,
  minutes,
  settle,
  wakesThroughInbox,
} from "../../../tests/helpers/idleLadderHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { UsageStore } from "../storage/usageStore";
import { seedTask } from "../tasks/seedTask";
import { PRIORITY_NOTICE_LEAD } from "./priorityNotice";
import { QUIET_LOOK_OPENING } from "./quietLook";

fakeCrewTimersEachTest();

const RESTARTED = "Your conversation has restarted:";
const BRIEF = "Goal: bring back the support answer.";
const MODEL = { provider: CLAUDE_PROVIDER_ID, id: "claude-opus-5-5" };

describe("a quiet turn in a new conversation", () => {
  const { clock, hostClock, clockedSetup } = idleLadderHarness();

  /** A task the first mate holds until an event, whose crewmate has no conversation open. */
  function held() {
    const earlier = join(scratchDir("quiet-turn-"), "earlier.jsonl");
    writeFileSync(earlier, "");
    const crewmate = fakeCrewmate({
      model: MODEL,
      sessionId: "s-new",
      resume: { backend: "pi", sessionFile: "/tmp/s-new.jsonl" },
      renewal: { from: earlier, changed: ["prompt"] },
    });
    const h = wakesThroughInbox(clockedSetup(crewmate, { usageLedger: { at: hostClock } }));
    const taskId = "t-held";
    seedTask(h.tasks, {
      id: taskId,
      title: "Ask support",
      status: "idle",
      sessionFile: earlier,
      createdAt: clock.now,
    });
    h.tasks.recordBrief(taskId, [BRIEF]);
    new UsageStore(h.db).record({
      taskId,
      accountId: "acct_claude",
      model: MODEL,
      usage: { input: 6, output: 38, cacheRead: 0, cacheWrite: 41_200, cacheLifetime: "1h" },
      requestStartedAt: clock.now,
      at: clock.now,
    });
    const held = h.tasks.turns.hold(taskId, {
      until: clock.now + minutes(600),
      reason: "support answers the ticket",
      ref: "rule-support-answers",
      update: { device: null, from: "0.8.19" },
    });
    expect(held.ok).toBe(true);
    // The idle clock a waiting task already has when its look comes due.
    h.tasks.turns.markIdle(taskId, { at: clock.now });
    expect(h.tasks.get(taskId)?.idleSince).toBe(clock.now);
    const kept = () => {
      const record = h.tasks.get(taskId);
      return {
        gate: record?.gate,
        idleSince: record?.idleSince,
        recoveryRung: record?.recoveryRung,
      };
    };
    const reports = () => h.tasks.timeline(taskId).filter((event) => event.kind === "report");
    const look = async () => {
      clock.now += minutes(54);
      h.supervisor.watch.sendQuietLooks();
      await settle();
      await settle();
    };
    const raise = async () => {
      h.tasks.updateFields(taskId, { priority: 0 }, "firstmate");
      expect(h.supervisor.notePriority(taskId, 2)).toBe(true);
      await h.supervisor.watch.sweepInbox(clock.now);
      await settle();
    };
    return { ...h, crewmate, taskId, kept, reports, look, raise };
  }

  it.each([
    { reads: "a quiet look", send: "look" as const, words: QUIET_LOOK_OPENING },
    { reads: "a priority notice", send: "raise" as const, words: PRIORITY_NOTICE_LEAD },
  ])("keeps a hold with its event through $reads", async ({ send, words }) => {
    const h = held();
    const before = h.kept();
    expect(before.gate).toMatchObject({
      ref: "rule-support-answers",
      update: { device: null, from: "0.8.19" },
    });
    await h[send]();
    expect(h.crewmate.promptCalls).toHaveLength(1);
    expect(h.crewmate.promptCalls[0]).toContain(RESTARTED);
    expect(h.crewmate.promptCalls[0]).toContain(words);
    await endTurn(h.crewmate, h.taskId, "Still waiting for support.");

    expect(h.kept()).toEqual(before);
    expect(h.reports()).toEqual([]);
    expect(h.ops).toEqual([]);
    expect(h.inbox.allFor(h.taskId)).toEqual([]);
  });

  it("drops only the look when its provider fails, so the next turn still reads why the conversation is new", async () => {
    const h = held();
    const before = h.kept();
    await h.look();
    await failTurn(h.crewmate, h.taskId, "upstream 529");
    expect(h.kept()).toEqual(before);
    expect(h.ops).toEqual([]);
    expect(h.crewmate.promptCalls).toHaveLength(1);

    await h.supervisor.steer.steerCrewmate(h.taskId, "Support answered; read it.");
    await settle();
    const next = h.crewmate.promptCalls.at(-1) ?? "";
    expect(next).toContain(RESTARTED);
    expect(next).toContain(BRIEF);
    expect(next).not.toContain(QUIET_LOOK_OPENING);
  });

  // The rule must not reach work under way: the notice waits for the turn's end, and the fresh
  // conversation that goes on with the work reads it beside its restart's reason.
  it("still reports the work a full conversation's replacement carries on beside a priority notice", async () => {
    const crewmate = fakeCrewmate();
    const fresh = fakeCrewmate({
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const h = wakesThroughInbox(clockedSetup(crewmate, { crewmates: [fresh] }));
    const { taskId } = await h.supervisor.intake.commission({
      title: "Read the big logs",
      intent: intentOf("read every log part and report"),
    });
    await settle();
    h.tasks.updateFields(taskId, { priority: 0 }, "firstmate");
    expect(h.supervisor.notePriority(taskId, 2)).toBe(true);
    crewmate.emit({
      type: "turn_failed",
      taskId,
      error: "This request exceeds the context window.",
      contextOverflow: true,
    });
    await endTurn(crewmate, taskId);
    await settle();
    expect(fresh.promptCalls).toHaveLength(1);
    expect(fresh.promptCalls[0]).toContain(RESTARTED);
    expect(fresh.promptCalls[0]).toContain(PRIORITY_NOTICE_LEAD);
    await endTurn(fresh, taskId, "The third log part holds the error.");
    expect(
      h.tasks
        .timeline(taskId)
        .filter((event) => event.kind === "report")
        .map((event) => event.text),
    ).toEqual(["The third log part holds the error."]);
  });
});
