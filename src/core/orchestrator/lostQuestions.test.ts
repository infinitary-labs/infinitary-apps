/**
 * A close that takes a question down names it (docs/task-record.md, "A
 * question a close takes down"). The intent is an outside report of a task
 * that closed while its card still held a button for an action the person
 * had asked for: the card went, the action was lost and nothing said so.
 * Each case drives the real CrewSupervisor, closes the task one way the app
 * can, and reads what the first mate, the next crewmate, the person dropping
 * the task and the record's Activity are told.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Card, CardAction } from "@shared/cards";
import { dropReviewKeys } from "@shared/recordDrop";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  METER_ACTION,
  SETTLE_MERGE,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import * as firstmate from "../../../tests/helpers/firstmateHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { taskFeedLine } from "../tasks/taskFeed";
import type { TaskService } from "../tasks/taskService";
import { discardedText } from "./settleWords";

fakeCrewTimersEachTest();

const TITLE = "Make the charts repository public?";
const CHOICES: CardAction[] = [
  { id: "public", label: "Make it public", default: true },
  { id: "private", label: "Keep it private" },
];
/** The words every close's answer to the first mate ends with, for the question above. */
const told = (cardId: string) =>
  `This takes down a question the captain had not answered: "${TITLE}" (card ${cardId}; choices: "Make it public", "Keep it private"). If it still matters, ask it again on a card.`;

/** The Activity lines a close left for the questions it took down. */
const activity = (tasks: TaskService, taskId: string) =>
  tasks.timeline(taskId).flatMap((event) => {
    const record = tasks.get(taskId);
    return event.data?.lostQuestion && record ? [taskFeedLine(record, event)?.text] : [];
  });
const LINE = `Its question "${TITLE}" went unanswered when the task closed`;

const cardOn = (taskId: string, patch: Partial<Card> = {}): Card => ({
  id: `card-${taskId}`,
  taskId,
  author: "crewmate",
  priority: 50,
  title: TITLE,
  meta: "crewmate 7",
  body: "<p>The charts are ready to share.</p>",
  actions: CHOICES,
  status: "ready",
  createdAt: Date.now(),
  ...patch,
});

/** A crewmate at rest on its task, its question up. */
async function asking() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Publish the charts",
    intent: intentOf("make the charts repository public"),
  });
  await tick();
  h.supervisor.cards.put(cardOn(taskId));
  crewmate.finishPrompt();
  await tick();
  expect(h.cards().map((card) => card.title)).toContain(TITLE);
  return { ...h, crewmate, taskId, cardId: `card-${taskId}` };
}

describe("a close that takes an unanswered question down", () => {
  it("names it in the first mate's notice of a failed task", async () => {
    const h = await asking();
    await h.supervisor.steer.steerCrewmate(h.taskId, "Check the charts once more.");
    await tick();
    h.crewmate.failPrompt("the model's connection ended");
    await tick();

    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "dropped", closedReason: "failed" });
    const notice = h.ops.filter((line) => line.includes("failed: the model's connection ended"));
    expect(notice).toHaveLength(1);
    expect(notice[0]).toContain(told(h.cardId));
    expect(activity(h.tasks, h.taskId)).toEqual([LINE]);
    expect(h.cards().filter((card) => card.taskId === h.taskId)).toEqual([]);
  });

  it("names it after the captain's Discard, in what the first mate hears", async () => {
    const h = await asking();
    const outcome = await h.supervisor.settling.settle.reportCardSettle(h.taskId, "discard");
    await tick();

    expect(outcome.text).toBe(`${discardedText()} ${told(h.cardId)}`);
    expect(activity(h.tasks, h.taskId)).toEqual([LINE]);
  });

  it("hands it to the crewmate a stronger model starts, with its card's file", async () => {
    const h = await asking();
    const previous = h.tasks.get(h.taskId);
    const before = h.crewmate.promptCalls.length;
    await h.supervisor.intake.commission({
      title: "Publish the charts",
      intent: intentOf("try again with a stronger model"),
      shape: { escalate_from: previous?.key },
    });
    await tick();

    expect(h.tasks.get(h.taskId)?.closedReason).toBe("superseded");
    expect(activity(h.tasks, h.taskId)).toEqual([LINE]);
    const brief = h.crewmate.promptCalls.slice(before).join("\n");
    expect(brief).toContain(
      `${previous?.key} closed with a question the captain had not answered, and its card went down with it. Ask it again, on a card of your own, only if it still applies to your work:`,
    );
    const file = new RegExp(
      `- "${TITLE.replace("?", "\\?")}" \\(choices: "Make it public", "Keep it private"\\)\\. Its card is saved whole in (.+); open it to read what it asked\\.`,
    ).exec(brief)?.[1];
    expect(file && existsSync(file)).toBe(true);
    expect(readFileSync(file ?? "", "utf8")).toContain("The charts are ready to share.");
  });

  it("stays in Activity after the captain's Drop task, on work started or not", async () => {
    const h = await asking();
    expect(h.supervisor.hostOps.runTaskOp(h.taskId, "stop-task")).toBeUndefined();
    await tick();
    expect(h.tasks.get(h.taskId)?.status).toBe("dropped");
    expect(activity(h.tasks, h.taskId)).toEqual([LINE]);

    const waiting = h.supervisor.intake.plan({
      title: "Chart the inner harbour",
      intent: intentOf("chart it"),
    });
    h.supervisor.cards.put(cardOn(waiting.id));
    const review = dropReviewKeys(h.tasks.dropEffects(waiting.id));
    expect(h.supervisor.hostOps.runTaskOp(waiting.id, "drop-task", review)).toBeUndefined();
    expect(activity(h.tasks, waiting.id)).toEqual([LINE]);
  });

  it("keeps quiet about a note, a step only the captain can do and a question already answered", async () => {
    const h = await asking();
    h.supervisor.cards.put(
      cardOn(h.taskId, { id: "note", title: "The charts are up", actions: [] }),
    );
    const asked = h.supervisor.cards.get(h.cardId);
    if (!asked) throw new Error("The question left no card");
    h.supervisor.cards.resolve(asked, "private", "private");
    expect((await h.supervisor.settling.settle.reportCardSettle(h.taskId, "discard")).text).toBe(
      discardedText(),
    );
    expect(activity(h.tasks, h.taskId)).toEqual([]);

    const step = seedTask(h.tasks, { id: "step", title: "Reconnect the meter", status: "queued" });
    seedDelivery(h.tasks, step.id, {
      captainAction: {
        requirements: [{ source: h.taskId, offer: "offer-1", action: METER_ACTION }],
        generation: 1,
        state: "ready",
        cardId: `card-${step.id}`,
        presentedGeneration: 1,
        activatedAt: 1,
      } as unknown as TaskDelivery["captainAction"],
    });
    h.supervisor.cards.put(cardOn(step.id));
    h.supervisor.intake.dropTask(step.key, { reason: "The meter went back." });
    expect(activity(h.tasks, step.id)).toEqual([]);
  });

  it("counts a merge card when the task stops without merging, never after its merge", async () => {
    const merge: Partial<Card> = {
      title: "The charts are ready to merge",
      actions: [{ id: "merge", label: "Merge", default: true, effect: SETTLE_MERGE }],
    };
    const lines: Record<string, (string | undefined)[]> = {};
    for (const reason of ["merged", "finished"] as const) {
      const h = await asking();
      h.supervisor.cards.put(cardOn(h.taskId, merge));
      h.supervisor.settling.closing.closeAndPurge([h.taskId], () =>
        h.tasks.close(h.taskId, { status: "done", reason, actor: "host" }),
      );
      lines[reason] = activity(h.tasks, h.taskId);
    }
    expect(lines).toEqual({
      merged: [],
      finished: [
        'Its question "The charts are ready to merge" went unanswered when the task closed',
      ],
    });
  });
});

describe("the first mate's own close, told which question it took down", () => {
  async function seat() {
    const f = firstmate.setup({ silent: true });
    await f.agent.converse("stop the charts work, I no longer want it");
    const tools = firstmate.toolsOf(f.specs);
    const call = async (tool: string, task: string, args: Record<string, unknown>) =>
      (await tools.get(tool)?.execute("call", { task, task_id: task, ...args }))?.content[0]?.text;
    const asks = (id: string, status: "idle" | "queued") => {
      const task = seedTask(f.tasks, {
        id,
        title: `Publish the ${id}`,
        status,
        shape: { kind: "implement", delivery_ask: "queue-pr" },
      });
      f.supervisor.cards.put(cardOn(id));
      return task;
    };
    return { f, call, asks };
  }

  it.each([
    [
      "a cancel",
      "idle",
      "interrupt_crewmate",
      { mode: "cancel", closing_sentence: "You no longer want it, so I stopped it." },
    ],
    [
      "a discard",
      "idle",
      "settle_task",
      { mode: "discard", confirm: true, closing_sentence: "You no longer want it." },
    ],
    [
      "a close on the captain's words",
      "idle",
      "settle_task",
      {
        mode: "done",
        why: "finished",
        evidence: "The captain called the charts work finished as it stands.",
        captain_words: "turn",
        closing_sentence: "You called it finished, so I closed it.",
      },
    ],
    ["a drop from the backlog", "queued", "update_task", { drop: true, reason: "Not wanted." }],
  ] as const)("%s", async (_how, status, tool, args) => {
    const { f, call, asks } = await seat();
    const task = asks("charts", status);
    const answer = await call(tool, task.key, args);
    await firstmate.tick();

    expect(["done", "dropped"]).toContain(f.tasks.get(task.id)?.status);
    expect(answer).toContain(told("card-charts"));
    expect(activity(f.tasks, task.id)).toEqual([LINE]);
  });
});
