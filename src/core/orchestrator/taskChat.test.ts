/**
 * A backlog task's chat, as `HostOps.chatFromRecord` raises it and a
 * crewmate's brief reads it (docs/card-threads.md, "Chat about a backlog
 * task"). Issue #1298 asks: "give the backlog task's window the same
 * button. The chat should stay with the task, so its crewmate can read it
 * once the task starts. The task must stay in the backlog: chatting must
 * not start it." Each case drives a real CrewSupervisor through the crew
 * harness and reads the card, the task and the crewmate's first prompt.
 */

import {
  chatClosedRefusal,
  chatMissingRefusal,
  chatNotBacklogRefusal,
  chatStartedRefusal,
} from "@shared/recordChat";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";

fakeCrewTimersEachTest();

const ASK = "Chart the harbour before the spring tides.";
const CAPTAIN_SAYS = "Start with the north channel; the south one silted up last winter.";
const FIRSTMATE_SAYS = "Noted: the north channel first, and the south channel left out.";

function planned() {
  const crewmate = fakeCrewmate();
  const ctx = setup(crewmate);
  const task = ctx.supervisor.intake.plan({ title: "Chart the harbour", intent: intentOf(ASK) });
  return { ...ctx, crewmate, task };
}

describe("a backlog task's chat", () => {
  it("opens a note the first mate answers, and leaves the task unstarted in the backlog", () => {
    const { supervisor, tasks, ops, task } = planned();
    expect(tasks.get(task.id)?.startPolicy).toBe("on-request");

    const opened = supervisor.hostOps.chatFromRecord(task.id);

    expect(opened).toEqual({ ok: true, cardId: `card-task-chat-${task.id}` });
    expect(supervisor.cards.get(`card-task-chat-${task.id}`)).toMatchObject({
      taskId: task.id,
      author: "host",
      answeredBy: "firstmate",
      actions: [],
      title: "Chat about Chart the harbour",
    });
    expect(tasks.get(task.id)).toMatchObject({ status: "open", startPolicy: "on-request" });
    expect(tasks.get(task.id)?.startedAt ?? null).toBeNull();
    expect(tasks.starts.startAttemptOf(task.id)).toBeUndefined();
    // Nobody was woken and no crewmate began.
    expect(ops).toEqual([]);
  });

  it("keeps one chat per task: a second press and a press after Got it both reach the same thread", () => {
    const { supervisor, task } = planned();
    const first = supervisor.hostOps.chatFromRecord(task.id);
    if (!first.ok) throw new Error(first.text);
    supervisor.cards.addMessage(first.cardId, "captain", CAPTAIN_SAYS);

    expect(supervisor.hostOps.chatFromRecord(task.id)).toEqual(first);
    expect(supervisor.cards.snapshot().filter((card) => card.taskId === task.id)).toHaveLength(1);

    supervisor.pressNote(first.cardId);
    expect(supervisor.cards.get(first.cardId)).toBeUndefined();
    expect(supervisor.hostOps.chatFromRecord(task.id)).toEqual(first);
    expect(supervisor.cards.get(first.cardId)?.taskId).toBe(task.id);
    expect(supervisor.cards.messages(first.cardId).map((message) => message.text)).toEqual([
      CAPTAIN_SAYS,
    ]);
  });

  it("refuses a task that started, closed, is queued or is not here, and raises nothing", async () => {
    const { supervisor, tasks, task } = planned();
    const key = tasks.get(task.id)?.key || task.id;
    expect(supervisor.hostOps.chatFromRecord("no-such-task")).toEqual({
      ok: false,
      text: chatMissingRefusal("no-such-task"),
    });

    supervisor.hostOps.runTaskOp(task.id, "start-task");
    await tick();
    expect(tasks.get(task.id)?.status).toBe("active");
    expect(supervisor.hostOps.chatFromRecord(task.id)).toEqual({
      ok: false,
      text: chatStartedRefusal(key),
    });

    const dropped = supervisor.intake.plan({ title: "Never mind", intent: intentOf("nope") });
    const droppedKey = tasks.get(dropped.id)?.key || dropped.id;
    tasks.close(dropped.id, { status: "dropped", reason: "cancelled", actor: "captain" });
    expect(supervisor.hostOps.chatFromRecord(dropped.id)).toEqual({
      ok: false,
      text: chatClosedRefusal(droppedKey),
    });
    // Issue #1298 asks for Chat on backlog tasks: work queued to start by itself is not one.
    const queued = supervisor.intake.plan({ title: "Later", intent: intentOf("later") });
    const queuedKey = tasks.get(queued.id)?.key || queued.id;
    tasks.updateFields(queued.id, { startPolicy: "when-ready" }, "firstmate");
    expect(supervisor.hostOps.chatFromRecord(queued.id)).toEqual({
      ok: false,
      text: chatNotBacklogRefusal(queuedKey),
    });
    expect(supervisor.cards.snapshot().some((card) => card.id.startsWith("card-task-chat-"))).toBe(
      false,
    );
  });

  it("puts the chat in its crewmate's brief, oldest first, once the task starts", async () => {
    const { supervisor, crewmate, task } = planned();
    const opened = supervisor.hostOps.chatFromRecord(task.id);
    if (!opened.ok) throw new Error(opened.text);
    supervisor.cards.addMessage(opened.cardId, "captain", CAPTAIN_SAYS);
    supervisor.cards.addMessage(opened.cardId, "firstmate", FIRSTMATE_SAYS);

    supervisor.hostOps.runTaskOp(task.id, "start-task");
    await tick();

    const brief = crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(ASK);
    expect(brief).toContain(`under its chat card card-task-chat-${task.id}, oldest first.`);
    expect(brief).toContain(`- captain: ${CAPTAIN_SAYS}\n- firstmate: ${FIRSTMATE_SAYS}`);
  });

  it("adds nothing to the brief of a task nobody chatted about", async () => {
    const { supervisor, crewmate, task } = planned();
    supervisor.hostOps.chatFromRecord(task.id);
    supervisor.hostOps.runTaskOp(task.id, "start-task");
    await tick();
    expect(crewmate.promptCalls[0] ?? "").toContain(ASK);
    expect(crewmate.promptCalls[0] ?? "").not.toContain("chat card");
  });
});
