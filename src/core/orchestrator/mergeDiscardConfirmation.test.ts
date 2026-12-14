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
import { asAView } from "../askedFromAView";
import { CaptainPlaces } from "../devices/captainPlaces";
import { TaskService } from "../tasks/taskService";

fakeCrewTimersEachTest();

async function readyMerge(captainPlaces?: CaptainPlaces) {
  const crewmate = fakeCrewmate();
  const closePullRequest = vi.fn(async () => ({ ok: true, text: "Pull request closed" }));
  const harness = setup(crewmate, {
    closePullRequest,
    ...(captainPlaces ? { captainPlaces } : {}),
  });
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
  return { ...harness, taskId, original: original!, closePullRequest };
}

function confirmation(cards: ReturnType<typeof setup>["cards"], taskId: string) {
  return cards().find((card) => card.author === "host" && card.taskId === taskId);
}

describe("merge-card discard confirmation (issue #467)", () => {
  it("keeps the task and original offer open on the first press", async () => {
    const { supervisor, workspace, tasks, cards, cardStore, taskId, original } = await readyMerge();
    const result = supervisor.cardActions.act(original.id, "discard", "chrome", {
      answers: [{ name: "anything_else", values: ["Keep this draft"], changed: true }],
    });
    await tick();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(result).toMatchObject({ staysOpen: true, refusal: "Discard this task?" });
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cards().find((card) => card.id === original.id)?.status).toBe("ready");
    expect(cardStore.chosenAction(original.id)).toBeUndefined();
    expect(confirmation(cards, taskId)).toBeDefined();
  });

  it("reuses the question, cancels safely, and requires a fresh explicit confirmation", async () => {
    const { supervisor, workspace, tasks, cards, cardStore, taskId, original } = await readyMerge();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const first = confirmation(cards, taskId)!;
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    expect(cards().filter((card) => card.author === "host" && card.taskId === taskId)).toHaveLength(
      1,
    );
    expect(confirmation(cards, taskId)?.id).toBe(first.id);
    expect(first.actions.find((action) => action.default)?.id).toBe("cancel-discard");
    supervisor.cardActions.act(first.id, "cancel-discard");
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cardStore.chosenAction(first.id)).toBe("cancel-discard");
    expect(cardStore.chosenAction(original.id)).toBeUndefined();
    expect(cards().some((card) => card.id === original.id)).toBe(true);
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const second = confirmation(cards, taskId)!;
    expect(second.id).not.toBe(first.id);
    expect(() => supervisor.cardActions.act(first.id, "confirm-discard")).toThrow();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    supervisor.cardActions.act(second.id, "confirm-discard");
    await tick();
    expect(workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
    expect(cardStore.chosenAction(second.id)).toBe("confirm-discard");
    expect(tasks.get(taskId)).toMatchObject({ status: "dropped", closedReason: "discarded" });
    expect(() => supervisor.cardActions.act(second.id, "confirm-discard")).toThrow();
    expect(workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
  });

  it("closes a direct pull request only after a fresh confirmation", async () => {
    const { supervisor, closePullRequest, cards, taskId, original } = await readyMerge();
    vi.spyOn(supervisor.facts, "taskDelivery").mockReturnValue("direct-pr");
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    expect(closePullRequest).not.toHaveBeenCalled();
    supervisor.cardActions.act(confirmation(cards, taskId)!.id, "cancel-discard");
    await tick();
    expect(closePullRequest).not.toHaveBeenCalled();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    expect(closePullRequest).not.toHaveBeenCalled();
    supervisor.cardActions.act(confirmation(cards, taskId)!.id, "confirm-discard");
    await tick();
    expect(closePullRequest).toHaveBeenCalledOnce();
    expect(closePullRequest).toHaveBeenCalledWith(taskId);
  });

  it("rejects stale submitted gestures before either press", async () => {
    const { supervisor, workspace, cards, taskId, original } = await readyMerge();
    const valid = {
      id: "gesture-current",
      lifecycleId: original.lifecycleId,
      offerId: original.offerId,
    };
    const wrong = [
      { ...valid, lifecycleId: "previous-lifecycle" },
      { ...valid, offerId: "previous-offer" },
      { ...valid, remounted: true },
    ];
    const refusal =
      "This action changed or still waits for other work. Read its current card before confirming.";
    for (const gesture of wrong)
      expect(() =>
        supervisor.cardActions.act(original.id, "discard", "chrome", undefined, gesture),
      ).toThrow(refusal);
    expect(confirmation(cards, taskId)).toBeUndefined();
    expect(
      supervisor.cardActions.act(original.id, "discard", "chrome", undefined, valid),
    ).toMatchObject({ staysOpen: true });
    await tick();
    const question = confirmation(cards, taskId)!;
    const confirmationGesture = {
      id: "gesture-confirmation",
      lifecycleId: question.lifecycleId,
      offerId: question.offerId,
    };
    for (const gesture of [
      { ...confirmationGesture, lifecycleId: "previous-lifecycle" },
      { ...confirmationGesture, offerId: "previous-offer" },
      { ...confirmationGesture, remounted: true },
    ])
      expect(() =>
        supervisor.cardActions.act(question.id, "confirm-discard", "chrome", undefined, gesture),
      ).toThrow(refusal);
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(supervisor.cards.get(question.id)).toBeDefined();
    supervisor.cardActions.act(
      question.id,
      "confirm-discard",
      "chrome",
      undefined,
      confirmationGesture,
    );
    await tick();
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
    const { supervisor, workspace, tasks, cards, cardStore, taskId, original } = await readyMerge();
    const head = "a4880805827478f502d7f2daa64687885bbb2085";
    const parent = "b4425fc66ec3cef230f3f52730a2e57b10510511";
    seedDelivery(tasks, taskId, { headSha: head });
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    vi.advanceTimersByTime(1);
    seedDelivery(tasks, taskId, { headSha: parent });
    vi.advanceTimersByTime(1);
    seedDelivery(tasks, taskId, { headSha: head });
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard")).toThrow(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(cardStore.chosenAction(question.id)).toBe("superseded");
    expect(cardStore.chosenAction(original.id)).toBeUndefined();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
  });

  // The words typed beside Discard live only with the press in memory, so a
  // confirmation the restart restored cannot discard as pressed: it retires,
  // and the merge card returns with nothing settled (review finding
  // discard-field-lifetime).
  it("retires a confirmation restored after a host restart, so typed words are never discarded without", async () => {
    const h = await readyMerge();
    h.supervisor.cardActions.act(h.original.id, "discard", "chrome", {
      answers: [{ name: "anything_else", values: ["Keep the branch notes"], changed: true }],
    });
    await tick();
    const question = confirmation(h.cards, h.taskId)!;
    await h.supervisor.disposeAll();
    const tasks = new TaskService({ db: h.db, strict: true });
    const restarted = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      async () => fakeCrewmate(),
      { tasks },
    );
    expect(() => restarted.cardActions.act(question.id, "confirm-discard")).toThrow(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    await tick();
    expect(h.workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(h.cardStore.chosenAction(question.id)).toBe("superseded");
    expect(h.cardStore.chosenAction(h.original.id)).toBeUndefined();
    expect(restarted.cards.get(h.original.id)?.status).toBe("ready");
    expect(tasks.get(h.taskId)?.status).not.toBe("dropped");
    await restarted.disposeAll();
  });

  // Discard pressed again after a restart asks a fresh question: the restored
  // one, whose press is gone, retires rather than taking the new press under
  // its old identity (review finding discard-field-lifetime).
  it("asks a fresh confirmation when Discard is pressed again after a host restart", async () => {
    const h = await readyMerge();
    h.supervisor.cardActions.act(h.original.id, "discard");
    await tick();
    const restored = confirmation(h.cards, h.taskId)!;
    await h.supervisor.disposeAll();
    const tasks = new TaskService({ db: h.db, strict: true });
    const restarted = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      async () => fakeCrewmate(),
      { tasks },
    );
    restarted.cardActions.act(h.original.id, "discard");
    await tick();
    const fresh = restarted.cards
      .snapshot()
      .find((card) => card.author === "host" && card.taskId === h.taskId);
    expect(fresh?.id).toBeDefined();
    expect(fresh?.id).not.toBe(restored.id);
    expect(h.cardStore.chosenAction(restored.id)).toBe("superseded");
    expect(() => restarted.cardActions.act(restored.id, "confirm-discard")).toThrow();
    expect(h.workspace.removeTaskWorktree).not.toHaveBeenCalled();
    restarted.cardActions.act(fresh!.id, "confirm-discard");
    await tick();
    expect(h.workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
    expect(tasks.get(h.taskId)).toMatchObject({ status: "dropped", closedReason: "discarded" });
    await restarted.disposeAll();
  });

  // A file attached beside Discard stays on the computer it was pressed
  // from, even when Confirm comes from another window (review finding
  // discard-field-origin).
  it("keeps a confirmed Discard's file as from the computer its first press came from", async () => {
    const mini = { id: "device-mini", name: "Sam's Mac mini", system: "macos" as const };
    const places = new CaptainPlaces({
      devices: () => [mini],
      homeName: () => "Sam's MacBook Pro",
      now: () => Date.now(),
    });
    const h = await readyMerge(places);
    asAView(
      () =>
        places.during(() =>
          h.supervisor.cardActions.act(h.original.id, "discard", "chrome", {
            answers: [],
            attachedFiles: [
              {
                kind: "reference",
                name: "notes.tar",
                path: "/Users/sam/notes.tar",
                bytes: 40 * 1024 * 1024,
                sha256: "c".repeat(64),
              },
            ],
          }),
        ),
      { view: mini.id },
    );
    await tick();
    places.during(() =>
      h.supervisor.cardActions.act(confirmation(h.cards, h.taskId)!.id, "confirm-discard"),
    );
    await tick();
    expect(h.workspace.removeTaskWorktree).toHaveBeenCalledTimes(1);
    const told = h.ops.filter((line) => line.includes("notes.tar"));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("stays on Sam's Mac mini");
    expect(told[0]).not.toContain("Sam's MacBook Pro: /Users/sam/notes.tar");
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
    const restarted = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      async () => fakeCrewmate(),
      { tasks },
    );
    expect(tasks.get(h.taskId)?.delivery?.discardChangeToken).toBe(token);
    seedDelivery(tasks, h.taskId, {
      headSha: "a4880805827478f502d7f2daa64687885bbb2085",
    });
    expect(() => restarted.cardActions.act(question.id, "confirm-discard")).toThrow(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    expect(h.workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(h.cardStore.chosenAction(question.id)).toBe("superseded");
    expect(h.cardStore.chosenAction(h.original.id)).toBeUndefined();
    expect(tasks.get(h.taskId)?.status).not.toBe("dropped");
    await restarted.disposeAll();
  });

  // A local-only change's rework commit is recorded only as its working
  // copy's tip, never as a push (#483): a commit after the first press must
  // retire the confirmation, or Confirm discards a version never shown
  // (review finding discard-binding-local-tip).
  it("retires a confirmation when a local-only change gets a newer commit", async () => {
    const { supervisor, workspace, tasks, cards, cardStore, taskId, original } = await readyMerge();
    tasks.delivery.recordChangeEvidence(taskId, {
      localTip: { head: "a4880805827478f502d7f2daa64687885bbb2085", at: Date.now() },
    });
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    vi.advanceTimersByTime(1);
    tasks.delivery.recordChangeEvidence(taskId, {
      localTip: { head: "b4425fc66ec3cef230f3f52730a2e57b10510511", at: Date.now() },
    });
    await tick();
    expect(cardStore.chosenAction(question.id)).toBe("superseded");
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard")).toThrow(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(cardStore.chosenAction(original.id)).toBeUndefined();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cards().some((card) => card.id === original.id)).toBe(true);
  });

  it("refuses a confirmation when the current change moved", async () => {
    const { supervisor, workspace, tasks, cards, cardStore, taskId, original } = await readyMerge();
    supervisor.cardActions.act(original.id, "discard");
    await tick();
    const question = confirmation(cards, taskId)!;
    seedDelivery(tasks, taskId, { headSha: "a8cfbf4c7fce2459a930e3ea76b5e74b9a2c6fc7" });
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard")).toThrow(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    await tick();
    expect(supervisor.cards.get(question.id)).toBeUndefined();
    expect(cardStore.chosenAction(question.id)).toBe("superseded");
    expect(() => supervisor.cardActions.act(question.id, "confirm-discard")).toThrow(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    expect(cardStore.chosenAction(question.id)).toBe("superseded");
    expect(cardStore.chosenAction(original.id)).toBeUndefined();
    expect(workspace.removeTaskWorktree).not.toHaveBeenCalled();
    expect(tasks.get(taskId)?.status).not.toBe("dropped");
    expect(cards().some((card) => card.id === original.id)).toBe(true);
  });
});
