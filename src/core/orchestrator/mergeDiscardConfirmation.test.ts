import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  completionBody,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  SETTLE_MERGE,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { TaskService } from "../tasks/taskService";

fakeCrewTimersEachTest();

async function readyMerge() {
  const crewmate = fakeCrewmate();
  const harness = setup(crewmate);
  const { taskId } = await harness.supervisor.intake.commission({
    title: "Drop it",
    intent: intentOf("done work"),
    shape: { rigor_ask: "quick" },
  });
  await tick();
  vi.spyOn(harness.supervisor.facts, "taskAutonomy").mockReturnValue(false);
  harness.specs[0]?.onCard?.({
    requiredActions: [],
    title: "The change is ready",
    body: completionBody("<p>The change is ready to merge.</p>"),
    actions: [{ id: "land", label: "Land locally", default: true, effect: SETTLE_MERGE }],
  });
  crewmate.finishPrompt();
  await tick();
  const original = harness.cards().find((card) => card.title === "The change is ready");
  expect(original).toBeDefined();
  return { ...harness, taskId, original: original! };
}

function confirmation(cards: ReturnType<typeof setup>["cards"], taskId: string) {
  return cards().find((card) => card.author === "host" && card.taskId === taskId);
}

describe("merge-card discard confirmation (issue #467)", () => {
  it("keeps the task and original offer open on the first press", async () => {
    const { supervisor, workspace, tasks, cards, taskId, original } = await readyMerge();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cards().find((card) => card.id === original.id)?.status).toBe("ready");
    expect(confirmation(cards, taskId)).toBeDefined();
  });

  it("reuses the question, cancels safely, and requires a fresh explicit confirmation", async () => {
    const { supervisor, workspace, tasks, cards, taskId, original } = await readyMerge();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const first = confirmation(cards, taskId)!;
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    expect(confirmation(cards, taskId)?.id).toBe(first.id);
    expect(first.actions.find((action) => action.default)?.id).toBe("cancel-discard");
    supervisor.cardActions.act(first.id, "cancel-discard");
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cards().some((card) => card.id === original.id)).toBe(true);
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const second = confirmation(cards, taskId)!;
    expect(second.id).not.toBe(first.id);
    supervisor.cardActions.act(first.id, "confirm-discard");
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    supervisor.cardActions.act(second.id, "confirm-discard");
    await tick();
    expect(workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
    expect(tasks.get(taskId)).toMatchObject({ status: "dropped", closedReason: "discarded" });
    supervisor.cardActions.act(second.id, "confirm-discard");
    expect(workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
  });

  it("rejects frame attempts to discard or confirm", async () => {
    const { supervisor, workspace, tasks, cards, taskId, original } = await readyMerge();
    expect(() => supervisor.cardActions.act(original.id, "discard", "frame")).toThrow();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard", "frame")).toThrow();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
  });

  it("keeps confirmation valid when only check status changes", async () => {
    const { supervisor, workspace, tasks, cards, taskId, original } = await readyMerge();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    seedDelivery(tasks, taskId, { ci: "green" });
    supervisor.cardActions.act(question.id, "confirm-discard");
    await tick();
    expect(workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
  });

  it("refuses a confirmation after the change moves away and back", async () => {
    const { supervisor, workspace, tasks, cards, taskId, original } = await readyMerge();
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const parent = execFileSync("git", ["rev-parse", "HEAD^"], { encoding: "utf8" }).trim();
    seedDelivery(tasks, taskId, { headSha: head });
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    vi.advanceTimersByTime(1);
    seedDelivery(tasks, taskId, { headSha: parent });
    vi.advanceTimersByTime(1);
    seedDelivery(tasks, taskId, { headSha: head });
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard")).toThrow();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
  });

  it("keeps the confirmation binding across a host restart", async () => {
    const h = await readyMerge();
    h.supervisor.cardActions.act(h.original.id, "discard");
    await tick();
    const question = confirmation(h.cards, h.taskId)!;
    const token = h.tasks.get(h.taskId)?.delivery?.discardChangeToken;
    expect(token).toBeTruthy();
    await h.supervisor.disposeAll();
    const tasks = new TaskService({ db: h.db, strict: true });
    const restarted = reboot({ paths: h.paths, db: h.db, workspace: h.workspace }, async () => fakeCrewmate(), { tasks });
    expect(tasks.get(h.taskId)?.delivery?.discardChangeToken).toBe(token);
    seedDelivery(tasks, h.taskId, { headSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() });
    expect(() => restarted.cardActions.act(question.id, "confirm-discard")).toThrow();
    expect(h.workspace.removeTaskWorktree).not.toHaveBeenCalled();
    await restarted.disposeAll();
  });

  it("refuses a confirmation when the current change moved", async () => {
    const { supervisor, workspace, tasks, cards, taskId, original } = await readyMerge();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    seedDelivery(tasks, taskId, { headSha: "a8cfbf4c7fce2459a930e3ea76b5e74b9a2c6fc7" });
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard")).toThrow();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cards().some((card) => card.id === original.id)).toBe(true);
  });
});
