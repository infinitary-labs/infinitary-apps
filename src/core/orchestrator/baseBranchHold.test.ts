import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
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
