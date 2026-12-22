import { describe, expect, it, vi } from "vitest";
import { commandHook, quitDuringHook, relaunch } from "../../../tests/helpers/commandHook";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";

fakeCrewTimersEachTest();
describe("close hooks", () => {
  it("does not settle queued work when its parts finish", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate());
    const parent = supervisor.intake.plan({
      title: "Build",
      intent: intentOf("Build"),
      startPolicy: "when-ready",
    });
    const child = supervisor.intake.plan({
      title: "Design",
      intent: intentOf("Design"),
      parent: parent.id,
    });
    tasks.close(child.id, { status: "done", reason: "finished", actor: "host" });
    expect(
      (
        await supervisor.settling.done.close(parent.id, {
          why: "finished",
          evidence: "Design complete",
        })
      ).text,
    ).toContain("has not started");
  });
  it("does not send the parent close line as evidence", async () => {
    const { supervisor, tasks } = setup(fakeCrewmate(), {
      hooks: commandHook(() => "if grep -q 'everything under it is finished'; then exit 2; fi"),
    });
    const parent = supervisor.intake.plan({ title: "Build", intent: intentOf("Build") });
    const child = supervisor.intake.plan({
      title: "Design",
      intent: intentOf("Design"),
      parent: parent.id,
    });
    tasks.close(child.id, { status: "done", reason: "finished", actor: "host" });
    supervisor.intake.completeContainers();
    await vi.waitFor(() => expect(supervisor.settling.locks.holder(parent.id)).toBeFalsy());
    expect(tasks.get(parent.id)?.status).toBe("done");
  });
  it("asks once for finished parts, then lets the first mate retry a held parent", async () => {
    let command = "echo incomplete >&2; exit 2";
    const hooks = commandHook(() => command);
    const { closeRuns } = hooks;
    const { supervisor, tasks, inbox, opWakes } = setup(fakeCrewmate(), {
      hooks,
    });
    const plan = (title: string, parent?: string) =>
      supervisor.intake.plan({ title, intent: intentOf(title), ...(parent ? { parent } : {}) });
    const sweep = () => supervisor.intake.completeContainers();
    const dropped = plan("Cancelled work");
    tasks.close(plan("Skipped", dropped.id).id, {
      status: "dropped",
      reason: "cancelled",
      actor: "host",
    });
    sweep();
    expect(tasks.get(dropped.id)?.status).toBe("dropped");
    expect(closeRuns).not.toHaveBeenCalled();

    const parent = plan("Build the meter");
    tasks.close(plan("Build", parent.id).id, { status: "done", reason: "finished", actor: "host" });
    sweep();
    expect(tasks.get(parent.id)?.status).toBe("open");
    await vi.waitFor(() =>
      expect(opWakes.some(({ line }) => line.includes("incomplete"))).toBe(true),
    );
    expect(opWakes.find((w) => w.line.includes("incomplete"))?.line).toContain(
      "the task stays open",
    );
    for (const { wake, origin, ref } of opWakes)
      inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref);
    sweep();
    expect(closeRuns).toHaveBeenCalledTimes(1);
    expect(
      opWakes.map(({ wake }) => wake.facts).filter((fact) => fact.kind === "settled"),
    ).toMatchObject([{ outcome: expect.stringContaining("incomplete") }]);
    expect(tasks.get(parent.id)?.status).toBe("open");

    command = "exit 0";
    const result = await supervisor.settling.done.close(parent.id, {
      why: "finished",
      evidence: "The meter is built and tested.",
    });
    expect(result.ok, result.text).toBe(true);
    expect(tasks.get(parent.id)?.status).toBe("done");
    expect(closeRuns).toHaveBeenCalledTimes(2);

    const next = plan("Improve the meter");
    tasks.close(plan("Design", next.id).id, { status: "done", reason: "finished", actor: "host" });
    sweep();
    const part = plan("Implement", next.id);
    await vi.waitFor(() => expect(supervisor.settling.locks.holder(next.id)).toBeFalsy());
    expect(tasks.get(next.id)?.status).toBe("open");
    tasks.close(part.id, { status: "done", reason: "finished", actor: "host" });
    sweep();
    await vi.waitFor(() => expect(tasks.get(next.id)?.status).toBe("done"));
    expect(closeRuns).toHaveBeenCalledTimes(4);
  });

  it("keeps merged work open after a thrown turn with one wake", async () => {
    const hooks = commandHook(() => "echo 'no evidence' >&2; exit 2");
    const crewmate = fakeCrewmate();
    const { supervisor, tasks, opWakes } = setup(crewmate, {
      hooks,
    });
    const { taskId } = await supervisor.intake.commission({
      title: "Build the meter",
      intent: intentOf("Build the meter"),
    });
    await tick();
    tasks.delivery.recordChangeEvidence(taskId, {
      ci: "merged",
      prNumber: 71,
      headSha: "a".repeat(40),
    });
    crewmate.failPrompt("The client exited.");
    await tick();
    expect(tasks.get(taskId)?.status).toBe("active");
    expect(opWakes.filter((w) => w.ref === taskId).map((w) => w.wake.facts.kind)).toEqual([
      "outage-failed",
    ]);
  });
  it("names the hook that kept a landed task open, to the first mate and its crewmate", async () => {
    const hooks = commandHook(() => "echo 'no evidence' >&2; exit 2");
    const crewmate = fakeCrewmate();
    const { supervisor, tasks } = setup(crewmate, {
      hooks,
    });
    const { taskId } = await supervisor.intake.commission({
      title: "Build the meter",
      intent: intentOf("Build the meter"),
    });
    await tick();
    crewmate.finishPrompt();
    await tick();
    const landed =
      'Merged "Build the meter" into main. The hook "tracker" kept SCR-1 open: no evidence. Once that is fixed, the task can be closed as done.';
    expect(await supervisor.settling.settle.settleTask(taskId, "land", undefined, "captain")).toBe(
      landed,
    );
    expect(tasks.get(taskId)?.status).toBe("active");
    await vi.waitFor(() => expect(crewmate.promptCalls.at(-1)).toContain(landed));
    expect(crewmate.promptCalls.at(-1)).toContain(
      "The task stays open because a hook kept it open;",
    );
  });

  async function builtTask(command: string) {
    const crewmate = fakeCrewmate();
    const app = setup(crewmate, { hooks: commandHook(() => command) });
    const { taskId } = await app.supervisor.intake.commission({
      title: "Build the meter",
      intent: intentOf("Build the meter"),
    });
    await tick();
    crewmate.finishPrompt();
    await tick();
    return { ...app, taskId };
  }

  it("says once that the app quit while a merge's hook ran, and again for a later ask", async () => {
    const app = await builtTask("exit 0");
    const land = (supervisor: typeof app.supervisor) =>
      void supervisor.settling.settle.settleTask(app.taskId, "land", undefined, "captain");
    const hung = quitDuringHook();
    land(app.supervisor);
    await vi.waitFor(() => expect(hung).toHaveBeenCalledTimes(1));
    const first = await relaunch(app);
    expect(first.notices).toEqual([expect.stringContaining("closing it as done asks again")]);
    expect((await relaunch(app)).notices).toEqual([]);
    expect(hung).toHaveBeenCalledTimes(1);
    expect(app.tasks.get(app.taskId)?.status).toBe("active");

    quitDuringHook();
    land(first.supervisor);
    await vi.waitFor(() => expect(hung).toHaveBeenCalledTimes(2));
    expect((await relaunch(app)).notices).toHaveLength(1);
    expect((await relaunch(app)).notices).toEqual([]);
  });

  it("has nothing to say at launch about a hook that answered", async () => {
    const app = await builtTask("echo 'no evidence' >&2; exit 2");
    await app.supervisor.settling.settle.settleTask(app.taskId, "land", undefined, "captain");
    expect(app.tasks.get(app.taskId)?.status).toBe("active");
    expect((await relaunch(app)).notices).toEqual([]);
  });
});
