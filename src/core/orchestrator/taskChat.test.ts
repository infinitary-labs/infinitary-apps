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
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";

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

  // The captain's ruling on the review: no Chat on work no crewmate of its own starts to read it.
  it("refuses a task assigned to the first mate and a parent with parts", () => {
    const { supervisor, tasks } = planned();
    const mine = seedTask(tasks, {
      id: "fm-own",
      title: "Turn off the nightly batch rule",
      shape: { kind: "unclear", doer: "firstmate" },
      startPolicy: "on-request",
      status: "queued",
    });
    const parent = seedTask(tasks, {
      id: "parent",
      title: "Chart every harbour",
      startPolicy: "on-request",
      status: "queued",
    });
    seedTask(tasks, {
      id: "part",
      title: "Chart the north harbour",
      parentId: parent.id,
      startPolicy: "on-request",
      status: "queued",
    });
    for (const record of [mine, parent])
      expect(supervisor.hostOps.chatFromRecord(record.id)).toEqual({
        ok: false,
        text: chatNotBacklogRefusal(record.key || record.id),
      });
    expect(supervisor.hostOps.chatFromRecord("part")).toMatchObject({ ok: true });
  });

  // The captain's ruling on the review: the note comes down at Start, its thread kept on the task.
  it("takes the note down once the task starts and keeps its thread with the task", async () => {
    const { supervisor, task } = planned();
    const opened = supervisor.hostOps.chatFromRecord(task.id);
    if (!opened.ok) throw new Error(opened.text);
    supervisor.cards.addMessage(opened.cardId, "captain", CAPTAIN_SAYS);

    supervisor.hostOps.runTaskOp(task.id, "start-task");
    await tick();

    expect(supervisor.cards.get(opened.cardId)).toBeUndefined();
    expect(supervisor.cards.messages(opened.cardId).map((message) => message.text)).toEqual([
      CAPTAIN_SAYS,
    ]);
  });

  // Issue #1298: "The chat should stay with the task": a start that fails sends it back to the backlog.
  it("keeps the chat and its thread when the start fails", async () => {
    const { supervisor, tasks, sessions, task } = planned();
    const opened = supervisor.hostOps.chatFromRecord(task.id);
    if (!opened.ok) throw new Error(opened.text);
    supervisor.cards.addMessage(opened.cardId, "captain", CAPTAIN_SAYS);
    vi.mocked(sessions.open).mockRejectedValueOnce(new Error("Claude is not signed in here."));

    supervisor.hostOps.runTaskOp(task.id, "start-task");
    await vi.waitFor(() => expect(sessions.open).toHaveBeenCalledTimes(1));
    await tick();

    expect(tasks.get(task.id)).toMatchObject({ status: "open", startPolicy: "on-request" });
    expect(supervisor.cards.get(opened.cardId)?.taskId).toBe(task.id);
    expect(supervisor.cards.messages(opened.cardId).map((message) => message.text)).toEqual([
      CAPTAIN_SAYS,
    ]);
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
