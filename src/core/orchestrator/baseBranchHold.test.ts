import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import { setup as firstmate, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import { TaskProtocol } from "../tasks/taskProtocol";
import { queryTasks } from "../tasks/taskQuery";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

// Intent: issue #336's second ask. A project set to ask for a base branch
// starts no change until the task names one or the project's own, and the
// first mate's start is told what to ask.
describe("a project that asks for a base branch before starting", () => {
  async function held() {
    const h = setup(fakeCrewmate());
    const meter = seedProject(h.db, {
      id: "meter",
      name: "meter",
      path: scratchDir("infinitary-meter-"),
      origin: "https://github.com/meter-co/meter.git",
      delivery: "direct-pr",
    });
    const meterProject = (
      h.db.prepare("SELECT project_id FROM repos WHERE id = ?").get(meter.id) as {
        project_id: string;
      }
    ).project_id;
    seedProject(h.db, {
      id: "local-repo",
      name: "local-repo",
      path: scratchDir("infinitary-local-repo-"),
      delivery: "local-only",
      project: meterProject,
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

  // The live proof found the held task's record and Tasks row reading as
  // waiting for a computer, which no computer would change.
  it("words its wait as the base branch choice on its record, the first mate's list and crew status", async () => {
    const h = await held();
    const records = new TaskProtocol({
      tasks: h.tasks,
      repos: { get: () => undefined },
      cards: { listOpen: () => [], snapshot: () => [] },
      broadcastEvent: () => {},
      emit: () => {},
      baseBranchHold: (record) => h.supervisor.hostOps.baseBranchHold(record),
    });
    const listed = () =>
      queryTasks(
        h.tasks,
        { ids: [h.taskId] },
        undefined,
        undefined,
        undefined,
        h.supervisor.toolHooks.taskQueryReach(),
      ).rows[0]?.waiting;
    const waits = () => [
      records.detail(h.taskId).queueWait?.line,
      listed(),
      h.supervisor.facts.crewStatus(h.taskId)[0]?.gate,
    ];
    for (const line of waits()) expect(line).toMatch(/^Waiting for a base branch choice · since /);
    h.repos.configure("meter", { askBaseBranch: false });
    for (const line of waits()) expect(line).not.toContain("base branch");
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

  // Issue #336: moving an unstarted task between eligible PR repositories on the
  // same computer while routing awaits restarts/binds preparation to the new
  // repository and base choice, never the earlier repository's checkout.
  it("prepares in the new repository when an unstarted task moves between eligible PR repositories during routing", async () => {
    const firstRoute = deferred<void>();
    let routeCalls = 0;
    const h = setup(fakeCrewmate(), {
      realRouter: () =>
        ({
          inOrder: <T>(run: () => Promise<T>) => run(),
          prepare: async (options: unknown) => {
            routeCalls += 1;
            if (routeCalls === 1) await firstRoute.promise;
            return options;
          },
          decide: () => ({
            choice: { provider: "openai-codex", id: "gpt-5.4" },
            bucket: "medium",
            rule: "R8",
          }),
          holdsAtALevel: () => true,
          reasoningChoice: () => undefined,
          servedProvider: () => "openai-codex",
          servedChoice: () => undefined,
        }) as never,
    });
    const dirA = scratchDir("infinitary-move-a-");
    const dirB = scratchDir("infinitary-move-b-");
    const repoA = seedProject(h.db, {
      id: "repo-a",
      name: "repo-a",
      path: dirA,
      origin: "https://github.com/meter-co/repo-a.git",
      delivery: "direct-pr",
    });
    const projectId = (
      h.db.prepare("SELECT project_id FROM repos WHERE id = ?").get(repoA.id) as {
        project_id: string;
      }
    ).project_id;
    const repoB = seedProject(h.db, {
      id: "repo-b",
      name: "repo-b",
      path: dirB,
      origin: "https://github.com/meter-co/repo-b.git",
      delivery: "direct-pr",
      project: projectId,
    });
    const created = h.tasks.create({
      id: "t-move-route",
      title: "Fix release checkout",
      prompt: "fix it",
      repoId: repoA.id,
      shape: { kind: "implement", base_branch: "release/a" },
    });
    const dispatch = h.supervisor.starts.dispatchQueuedTask(created.id);
    await vi.waitFor(() => expect(routeCalls).toBe(1));

    // Move to repo-b and update base_branch while routing awaits.
    h.tasks.updateFields(
      created.id,
      { repository: repoB.name, baseBranch: "release/b" },
      "firstmate",
    );
    firstRoute.resolve();
    await dispatch;
    await tick();

    expect(routeCalls).toBe(2);
    expect(h.workspace.createTaskWorktree).toHaveBeenCalledTimes(1);
    expect(h.workspace.createTaskWorktree).toHaveBeenCalledWith(
      created.id,
      dirB,
      undefined,
      undefined,
      expect.objectContaining({ stem: expect.any(String) }),
      "release/b",
      true,
    );
    expect(h.tasks.get(created.id)?.repoId).toBe(repoB.id);
    await h.supervisor.disposeAll();
  });
});

// Intent: issue #336's second ask, answered through the first mate's own
// update_task: the captain's choice is checked on the task as the edit leaves
// it, and a refused choice changes nothing.
describe("the first mate's update_task answering the ask", () => {
  async function asking() {
    const h = firstmate({ silent: true });
    const meter = seedProject(h.db, {
      id: "meter",
      name: "meter",
      path: scratchDir("infinitary-meter-"),
      origin: "https://github.com/meter-co/meter.git",
      delivery: "direct-pr",
    });
    const meterProject = (
      h.db.prepare("SELECT project_id FROM repos WHERE id = ?").get(meter.id) as {
        project_id: string;
      }
    ).project_id;
    seedProject(h.db, {
      id: "local-repo",
      name: "local-repo",
      path: scratchDir("infinitary-local-repo-"),
      delivery: "local-only",
      project: meterProject,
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

  it("treats a carried use_default_base as neutral on planned repository moves and in-place delivery changes, while refusing newly submitted selectors", async () => {
    const { h, update } = await asking();
    seedTask(h.tasks, {
      id: "t-move",
      title: "Moveable readings",
      status: "queued",
      repoId: "meter",
    });
    await update({ task: "t-move", use_default_base: true });
    expect(h.tasks.get("t-move")?.shape?.use_default_base).toBe(true);

    // Moving a planned task carrying use_default_base to a local-only repo succeeds.
    expect(await update({ task: "t-move", repository: "local-repo" })).not.toContain("Refused");
    expect(h.tasks.get("t-move")?.repoId).toBe("local-repo");

    // Newly submitting use_default_base in that local-only repo is still refused.
    expect(await update({ task: "t-move", use_default_base: true })).toContain("pull requests");

    // Switching a project's delivery to local-only in place still permits ordinary edits on a task carrying use_default_base.
    seedTask(h.tasks, {
      id: "t-inplace",
      title: "Original title",
      status: "queued",
      repoId: "meter",
      shape: { kind: "implement", use_default_base: true },
    });
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    await update({ task: "t-inplace", title: "Updated title" });
    expect(h.tasks.get("t-inplace")?.title).toBe("Updated title");
    expect(await update({ task: "t-inplace", use_default_base: true })).toContain("pull requests");

    // A planned task with a named base_branch is still refused when moving to local-only, unchanged.
    h.repos.configure("meter", { delivery: "direct-pr" });
    seedTask(h.tasks, {
      id: "t-named",
      title: "Named release work",
      status: "queued",
      repoId: "meter",
      shape: { kind: "implement", base_branch: "release/2.x" },
    });
    expect(await update({ task: "t-named", repository: "local-repo" })).toContain("pull requests");
    expect(h.tasks.get("t-named")?.repoId).toBe("meter");
    expect(h.tasks.get("t-named")?.shape?.base_branch).toBe("release/2.x");
  });
});
