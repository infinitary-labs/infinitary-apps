import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { setup as firstmate, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

// Intent: issue #336's second ask. A project set to ask for a base branch
// starts no change until the task names one or the project's own, and the
// first mate's start is told what to ask.
describe("a project that asks for a base branch before starting", () => {
  async function held() {
    const h = setup(fakeCrewmate());
    seedProject(h.db, {
      id: "meter",
      name: "meter",
      path: scratchDir("infinitary-meter-"),
      origin: "https://github.com/meter-co/meter.git",
      delivery: "direct-pr",
    });
    h.repos.configure("meter", { askBaseBranch: true });
    const filed = await h.supervisor.intake.commission({
      title: "Store the meter readings",
      intent: intentOf("store the meter readings"),
      repoId: "meter",
    });
    await tick();
    return { ...h, ...filed };
  }

  it("records the spawn and starts nothing until a base branch is chosen", async () => {
    const h = await held();
    expect(h.crewmate).toBe("base-branch");
    expect(h.tasks.get(h.taskId)?.status).toBe("open");
    expect(h.specs).toHaveLength(0);
    expect(await h.supervisor.starts.startQueuedNow(h.taskId)).toContain(
      "waits for a base branch choice",
    );
    await tick();
    expect(h.specs).toHaveLength(0);
  });

  it("notes the wait once on the timeline however often the ready sweep looks", async () => {
    const h = await held();
    await h.supervisor.watch.sweepGates(Date.now());
    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(h.specs).toHaveLength(0);
    const notes = h.tasks
      .timeline(h.taskId)
      .filter((event) => event.text === m.taskBaseBranchHold());
    expect(notes).toHaveLength(1);
  });

  it("starts at once in a project that does not ask", async () => {
    const h = await held();
    h.repos.configure("meter", { askBaseBranch: false });
    expect(await h.supervisor.starts.startQueuedNow(h.taskId)).toContain("is starting.");
  });

  it("starts once update_task names the task's base branch", async () => {
    const h = await held();
    h.tasks.updateFields(h.taskId, { baseBranch: "release" }, "firstmate");
    expect(await h.supervisor.starts.startQueuedNow(h.taskId)).toContain("is starting.");
    await tick();
    expect(h.tasks.get(h.taskId)?.status).toBe("active");
  });

  it("starts once update_task chooses the project's own branch", async () => {
    const h = await held();
    h.tasks.updateFields(h.taskId, { useDefaultBase: true }, "firstmate");
    expect(await h.supervisor.starts.startQueuedNow(h.taskId)).toContain("is starting.");
    await tick();
    expect(h.tasks.get(h.taskId)?.status).toBe("active");
  });

  // The captain's own Start that skips the first mate
  // reaches the held task as a wait for the choice, never a failed start.
  it("answers the captain's direct Start with the wait, not a failure", async () => {
    const h = await held();
    const answer = await h.supervisor.starts.startQueuedNow(h.taskId, {
      audience: "captain",
      direct: true,
    });
    await tick();
    expect(answer).toBe(m.taskBaseBranchHold());
    expect(h.specs).toHaveLength(0);
    expect(h.tasks.get(h.taskId)?.status).toBe("open");
    expect(
      h.tasks.timeline(h.taskId).filter((event) => event.text === m.taskBaseBranchHold()),
    ).toHaveLength(1);
  });

  // The backlog's own Start: the captain's Start on work filed to wait for one.
  it("answers the captain's Start on backlog work with the wait, keeping it in the backlog", async () => {
    const h = await held();
    const filed = h.supervisor.intake.plan({
      title: "Read the meter readings",
      intent: intentOf("read the meter readings"),
      repoId: "meter",
    });
    const answer = await h.supervisor.starts.startQueuedNow(filed.id, {
      audience: "captain",
      direct: true,
    });
    await tick();
    expect(answer).toBe(m.taskBaseBranchHold());
    const now = h.tasks.get(filed.id);
    expect(now?.status).toBe("open");
    expect(now?.startNotice).toBeFalsy();
    expect(h.tasks.starts.startAttemptOf(filed.id)).toBeUndefined();
  });

  it("holds a named branch that no longer fits once the project stops opening pull requests", async () => {
    const h = await held();
    h.tasks.updateFields(h.taskId, { baseBranch: "release" }, "firstmate");
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    const refusal = await h.supervisor.starts.startQueuedNow(h.taskId);
    expect(refusal).toContain("its base branch choice no longer fits");
    // A local-only project takes no choice, so the way out is clearing it.
    expect(refusal).toContain("Clear it with update_task base_branch set to an empty string");
    // The captain's own Start, which no first mate answers first, is held at the start itself.
    await h.supervisor.starts.startQueuedNow(h.taskId, { audience: "captain", direct: true });
    await tick();
    expect(h.specs).toHaveLength(0);
    expect(h.tasks.get(h.taskId)?.status).toBe("open");
    h.tasks.updateFields(h.taskId, { baseBranch: "" }, "firstmate");
    await h.supervisor.starts.startQueuedNow(h.taskId);
    await tick();
    expect(h.specs).toHaveLength(1);
  });

  it("refuses a base branch change once the work started", async () => {
    const h = await held();
    h.tasks.updateFields(h.taskId, { useDefaultBase: true }, "firstmate");
    await h.supervisor.starts.startQueuedNow(h.taskId);
    await tick();
    expect(() => h.tasks.updateFields(h.taskId, { baseBranch: "release" }, "firstmate")).toThrow(
      /started work keeps the branch it started from/,
    );
  });
});

// Intent: issue #336's second ask, answered through the first mate's own
// update_task: the captain's choice is checked on the task as the edit leaves
// it, and a refused choice changes nothing.
describe("the first mate's update_task answering the ask", () => {
  async function asking() {
    const h = firstmate({ silent: true });
    seedProject(h.db, {
      id: "meter",
      name: "meter",
      path: scratchDir("infinitary-meter-"),
      origin: "https://github.com/meter-co/meter.git",
      delivery: "direct-pr",
    });
    h.repos.configure("meter", { askBaseBranch: true });
    seedTask(h.tasks, {
      id: "t-store",
      title: "Store the meter readings",
      status: "queued",
      repoId: "meter",
    });
    seedTask(h.tasks, {
      id: "t-after",
      title: "Read the stored readings",
      status: "queued",
      repoId: "meter",
      shape: { kind: "implement", branch_from: h.tasks.get("t-store")?.key ?? "" },
    });
    const update = async (input: Record<string, unknown>) =>
      (
        await toolsOf(h.specs)
          .get("update_task")
          ?.execute("update", { ...input })
      )?.content[0]?.text ?? "";
    // The first mate is served its tools once its first turn runs.
    await h.agent.converse("Start the meter readings from release/2.x.");
    return { h, update };
  }

  it("records a named branch, then the project's own in its place", async () => {
    const { h, update } = await asking();
    await update({ task: "t-store", base_branch: "release/2.x" });
    expect(h.tasks.get("t-store")?.shape?.base_branch).toBe("release/2.x");
    await update({ task: "t-store", use_default_base: true });
    const shape = h.tasks.get("t-store")?.shape;
    expect(shape?.base_branch).toBeUndefined();
    expect(shape?.use_default_base).toBe(true);
  });

  it("refuses both choices at once and a branch beside branch_from, changing nothing", async () => {
    const { h, update } = await asking();
    expect(
      await update({ task: "t-store", base_branch: "release/2.x", use_default_base: true }),
    ).toContain("not both");
    expect(h.tasks.get("t-store")?.shape?.base_branch).toBeUndefined();
    expect(await update({ task: "t-after", base_branch: "release/2.x" })).toContain("branch_from");
    expect(h.tasks.get("t-after")?.shape?.base_branch).toBeUndefined();
  });

  it("accepts clearing a named branch the project no longer takes, and refuses naming one there", async () => {
    const { h, update } = await asking();
    await update({ task: "t-store", base_branch: "release/2.x" });
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    expect(await update({ task: "t-store", use_default_base: true })).toContain("pull requests");
    expect(h.tasks.get("t-store")?.shape?.base_branch).toBe("release/2.x");
    await update({ task: "t-store", base_branch: "" });
    expect(h.tasks.get("t-store")?.shape?.base_branch).toBeUndefined();
  });
});
