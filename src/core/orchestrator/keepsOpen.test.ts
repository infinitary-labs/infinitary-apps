import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  handedCard,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { firstmateUpdateTask } from "../../../tests/helpers/firstmateUpdateTask";
import { GUARD, plannerWithPlanCard } from "../../../tests/helpers/planCards";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { renderWake } from "./wakes";

/**
 * What a held answer still does, from the approved plan for outside #1940:
 * "Your choice still acts at once. The task closes when you answer its last
 * card." Which cards hold which close is `keepsOpen.bounded.test.ts`'s.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const PLAN = {
  id: "plan",
  title: "Split the repository in two",
  body: "<p>I recommend splitting it.</p>",
  asking: true,
  actions: [
    { id: "approve", label: "Approve and build", default: true },
    { id: "whole", label: "Leave it whole" },
  ],
};
const PRIVATE = {
  id: "private",
  title: "Make the repository private?",
  body: "<p>You asked me to make it private. It hides it from everyone else.</p>",
  asking: true,
  actions: [
    { id: "make-private", label: "Make it private", default: true },
    { id: "leave", label: "Leave it public" },
  ],
};
const ANSWER = {
  id: "answer",
  title: "How the split went",
  body: "<p>The split holds.</p>",
  answering: true,
};

const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await tick();
};

async function answerTask(...cards: { title: string }[]) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  h.supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => {
      h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref);
    },
    retryConverse: vi.fn(),
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Split the repository",
    intent: {
      ...intentOf("split it and make it private"),
      constraints: [{ kind: "read-only" }],
    },
  });
  await tick();
  for (const card of cards) {
    // Only a task's newest card can be its answer, and the clock stands still here.
    vi.setSystemTime(Date.now() + 1_000);
    await h.specs[0]?.onCard?.(card as never);
  }
  await endTurn(crewmate, taskId, "The cards are up.");
  await tick();
  const idOf = (title: string) =>
    h.supervisor.cards.snapshot().find((card) => card.taskId === taskId && card.title === title)
      ?.id as string;
  const wakesBefore = h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id);
  const promptsBefore = crewmate.promptCalls.length;
  return {
    ...h,
    taskId,
    crewmate,
    idOf,
    status: () => {
      const record = h.tasks.get(taskId);
      return { status: record?.status, closedReason: record?.closedReason };
    },
    /** What the first mate and the crewmate heard since the cards went up. */
    firstmateHeard: () =>
      h.inbox
        .allFor(FIRSTMATE_RECIPIENT)
        .filter((row) => !wakesBefore.includes(row.id))
        .map(renderWake),
    crewmateHeard: () => crewmate.promptCalls.slice(promptsBefore).map(String),
  };
}

describe("a choice on an answer task while another of its cards still asks", () => {
  it("reaches the first mate and the crewmate once each, naming the card still up, which still works", async () => {
    const h = await answerTask(PRIVATE, PLAN);
    const waiting = h.idOf(PRIVATE.title);
    const plan = h.idOf(PLAN.title);
    h.supervisor.cardActions.act(plan, "approve");
    await settle();

    const heard = h.firstmateHeard();
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain('"event":"answer_task_chosen"');
    expect(heard[0]).toContain('"label":"Approve and build"');
    expect(heard[0]).toContain(
      `"still_asks":{"id":"${waiting}","title":"Make the repository private?"}`,
    );
    // Its own card's offer and answers, whichever card is answered after it.
    expect(heard[0]).toContain(`"read_card":{"tool":"open_work","arguments":{"card":"${plan}"}}`);
    const steered = h.crewmateHeard();
    expect(steered).toHaveLength(1);
    expect(steered[0]).toContain('the user chose "Approve and build" (approve)');
    expect(steered[0]).toContain(`its card "Make the repository private?" (${waiting}) still asks`);
    expect(h.supervisor.cards.shown(waiting)?.actions.map((action) => action.label)).toEqual(
      expect.arrayContaining(["Make it private", "Leave it public"]),
    );

    await endTurn(h.crewmate, h.taskId, "The other card stays up.");
    h.supervisor.cardActions.act(waiting, "make-private");
    await settle();
    expect(h.status()).toEqual({ status: "done", closedReason: "answered" });
    // The first choice, unread until now, outlives the task's close.
    const all = h.firstmateHeard().join("\n");
    expect(all).toContain('"event":"answer_task_chosen"');
    expect(all).toContain('"event":"answer_task_closed"');
    expect(all).toContain('"label":"Make it private"');
  });

  it("tells the crewmate alone of Done on its answer, and closes on the last card", async () => {
    const h = await answerTask(PRIVATE, ANSWER);
    const waiting = h.idOf(PRIVATE.title);
    // Done carries no hint, which would promise a close, while the other card holds the task.
    expect(h.supervisor.cards.shown(h.idOf(ANSWER.title))?.noteDone).toMatchObject({
      label: "Done",
      restWords: "",
      closesTask: false,
    });
    h.supervisor.pressNote(h.idOf(ANSWER.title));
    await settle();
    expect(h.firstmateHeard()).toEqual([]);
    const steered = h.crewmateHeard();
    expect(steered).toHaveLength(1);
    expect(steered[0]).toContain('The captain pressed Done on your answer "How the split went"');
    expect(steered[0]).toContain(waiting);

    await endTurn(h.crewmate, h.taskId, "The other card stays up.");
    h.supervisor.cardActions.act(waiting, "leave");
    await settle();
    expect(h.status()).toEqual({ status: "done", closedReason: "answered" });
  });

  it("lets the first mate close it as answered once the waiting card is withdrawn", async () => {
    const h = await answerTask(PRIVATE, PLAN);
    h.supervisor.cardActions.act(h.idOf(PLAN.title), "approve");
    await settle();
    const early = await h.supervisor.settling.done.close(h.taskId, {
      why: "answered",
      evidence: "They approved the split.",
    });
    expect(early.ok).toBe(false);
    h.supervisor.cards.close(
      h.idOf(PRIVATE.title),
      { kind: "crewmate", taskId: h.taskId },
      "The approval settled it too.",
    );
    await h.specs[0]?.onReport?.("The approval settled both questions.", undefined, {
      finished: true,
    });
    await endTurn(h.crewmate, h.taskId, "The approval settled the private question too.");
    const closed = await h.supervisor.settling.done.close(h.taskId, {
      why: "answered",
      evidence: "They approved the split.",
    });
    expect(closed).toMatchObject({ ok: true });
    expect(h.status()).toEqual({ status: "done", closedReason: "answered" });
  });
});

describe("the first mate's own drop while a card still asks", () => {
  it("names the card and the way through", async () => {
    const h = await answerTask(PRIVATE);
    const refused = await h.supervisor.settling.drops.drop(h.taskId, {
      actor: "firstmate",
      reason: "discarded",
    });
    expect(refused).toMatchObject({
      ok: false,
      text: expect.stringContaining(
        `its card "Make the repository private?" (${h.idOf(PRIVATE.title)}) still asks the captain`,
      ),
    });
    expect(refused).toMatchObject({
      text: expect.stringContaining("Pass confirm true after the captain chose to drop it."),
    });
  });

  it("holds update_task drop on work that has not started, until confirmed", async () => {
    const h = await answerTask();
    const taskId = "t-archive";
    seedTask(h.tasks, { id: taskId, title: "Archive the old repository", status: "queued" });
    h.supervisor.addFirstmateCard({ ...PRIVATE, taskId });
    const updateTask = firstmateUpdateTask(h);
    const drop = { task: taskId, drop: true, reason: "no longer needed" };
    expect(await updateTask(drop)).toContain("still asks the captain");
    expect(h.tasks.get(taskId)?.status).toBe("open");
    await updateTask({ ...drop, confirm: true });
    expect(h.tasks.get(taskId)?.status).toBe("dropped");
  });
});

describe("a builder briefed from a task whose cards were answered one by one", () => {
  async function planThenQuestion(declared: Record<string, unknown>) {
    const h = await plannerWithPlanCard(declared);
    const planKey = h.tasks.get(h.taskId)?.key as string;
    // The question is the task's newer card, and its answer the newer choice.
    vi.setSystemTime(Date.now() + 1_000);
    await h.specs[0]?.onCard?.(PRIVATE);
    await settle();
    const question = h.cardStore.listOpen().find((card) => card.title === PRIVATE.title);
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome", { answers: [] });
    await settle();
    h.supervisor.cardActions.act(question?.id as string, "make-private");
    await settle();
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "done", closedReason: "answered" });
    const brief = async () => {
      await h.supervisor.intake.commission({
        title: "Add the guard",
        intent: intentOf("build the guard"),
        shape: { basis: planKey },
      });
      await settle();
      return (
        h.crewmate.promptCalls
          .map(String)
          .find((call) => call.includes(`grounded in ${planKey}`)) ?? ""
      );
    };
    return { brief, planKey };
  }

  it("hands over the plan the offer names, never the question answered after it", async () => {
    const h = await planThenQuestion({ parts: [GUARD], required_actions: [] });
    const brief = await h.brief();
    expect(handedCard(brief).body).toContain("Part 1 adds the guard.");
    expect(brief).toContain('by choosing "Approve and build"');
    expect(brief).not.toContain("Make it private");
  });

  it("hands over each card with its own choice when the plan offered no parts", async () => {
    const h = await planThenQuestion({});
    const brief = await h.brief();
    const [newest = "", other = ""] = brief.split("The captain also chose on another card of");
    expect(newest).toContain('by choosing "Make it private"');
    expect(newest).not.toContain('by choosing "Approve and build"');
    expect(handedCard(newest).body).toContain("You asked me to make it private.");
    expect(other).toContain('by choosing "Approve and build"');
    expect(handedCard(other).file).toContain(`${h.planKey}-2.html`);
    expect(handedCard(other).body).toContain("Part 1 adds the guard.");
  });
});
