import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  type SetupExtras,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import { setup as firstmate, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startHomeProjects } from "../homeProjects";
import { seedTask } from "../tasks/seedTask";
import { TaskProtocol } from "../tasks/taskProtocol";
import { queryTasks } from "../tasks/taskQuery";
import { REQUESTED_GO_LINES } from "../tasks/taskStarts";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

// Intent: issue #336's second ask. A project set to ask for a base branch
// starts no change until the task names one or the project's own, and the
// first mate's start is told what to ask.
describe("a project that asks for a base branch before starting", () => {
  async function held(extras: SetupExtras = {}) {
    const h = setup(fakeCrewmate(), extras);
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

  /** The three readers of a queued wait: the record and board, the first mate's task list, crew status. */
  function readers(h: Awaited<ReturnType<typeof held>>) {
    const records = new TaskProtocol({
      tasks: h.tasks,
      repos: { get: () => undefined },
      cards: { listOpen: () => [], snapshot: () => [] },
      broadcastEvent: () => {},
      emit: () => {},
      baseBranchWait: (record) => h.supervisor.hostOps.baseBranchWait(record),
    });
    const reach = h.supervisor.toolHooks.taskQueryReach();
    const lines = (id: string) => [
      records.detail(id).queueWait?.line,
      queryTasks(h.tasks, { ids: [id] }, undefined, undefined, undefined, reach).rows[0]?.waiting,
      h.supervisor.facts.crewStatus(id)[0]?.gate,
    ];
    return { records, lines };
  }

  it("words its wait as the base branch choice on its record, the first mate's list and crew status", async () => {
    const h = await held();
    const { records, lines } = readers(h);
    for (const line of lines(h.taskId))
      expect(line).toMatch(/^Waiting for a base branch choice · since /);
    expect(records.detail(h.taskId).queueWait?.said).toEqual({ m: "taskQueueWaitBaseBranch" });
    h.repos.configure("meter", { askBaseBranch: false });
    for (const line of lines(h.taskId)) expect(line).not.toContain("base branch");
  });

  // docs/forge.md: a named branch that no longer fits is cleared where the
  // project takes no choice, which update_task accepts, and is not the same
  // wait as a choice nobody made.
  it("words a named branch a project no longer takes as a wait for clearing it", async () => {
    const h = await held();
    const { records, lines } = readers(h);
    h.tasks.updateFields(h.taskId, { baseBranch: "release" }, "firstmate");
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    for (const line of lines(h.taskId))
      expect(line).toMatch(/^Waiting for its base branch to be cleared: release no longer fits · /);
    expect(records.detail(h.taskId).queueWait?.said).toEqual({
      m: "taskQueueWaitClearBase",
      a: { branch: "release" },
    });
    h.tasks.updateFields(h.taskId, { baseBranch: "" }, "firstmate");
    for (const line of lines(h.taskId)) expect(line).not.toContain("base branch");
  });

  // docs/forge.md: where the project still takes a choice, a named branch
  // that no longer fits, here beside another task's work it starts from, is
  // chosen again.
  it("words a named branch that no longer fits a project still taking a choice as a wait for a new one", async () => {
    const h = await held();
    const { records, lines } = readers(h);
    seedTask(h.tasks, {
      id: "t-from",
      title: "Store the readings from release",
      status: "queued",
      repoId: "meter",
      shape: {
        kind: "implement",
        base_branch: "release",
        branch_from: h.tasks.get(h.taskId)?.key ?? "",
      },
    });
    h.tasks.starts.recordGo("t-from", "firstmate", REQUESTED_GO_LINES.firstmate, false);
    for (const line of lines("t-from"))
      expect(line).toMatch(/^Waiting for a new base branch: release no longer fits · /);
    expect(records.detail("t-from").queueWait?.said).toEqual({
      m: "taskQueueWaitStaleBase",
      a: { branch: "release" },
    });
  });

  it("notes a named branch a project no longer takes in its own words, and answers the captain's Start so", async () => {
    const h = await held();
    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    h.tasks.updateFields(h.taskId, { baseBranch: "release" }, "firstmate");
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    await h.supervisor.watch.sweepGates(Date.now());
    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    let fact: unknown;
    const answer = await h.supervisor.starts.startQueuedNow(h.taskId, {
      audience: "captain",
      direct: true,
      saidAs: (said) => {
        fact = said;
      },
    });
    await tick();
    expect(answer).toBe(m.taskBaseBranchHoldStartClear({ branch: "release" }));
    expect(fact).toEqual({ m: "taskBaseBranchHoldStartClear", a: { branch: "release" } });
    const notes = h.tasks.timeline(h.taskId).filter((event) => event.text.startsWith("waits for"));
    expect(notes.map((event) => event.text)).toEqual([
      m.taskBaseBranchHold(),
      m.taskBaseBranchHoldClear({ branch: "release" }),
    ]);
    expect(notes.map((event) => event.data?.said)).toEqual([
      { m: "taskBaseBranchHold" },
      { m: "taskBaseBranchHoldClear", a: { branch: "release" } },
    ]);
    expect(h.specs).toHaveLength(0);
    expect(h.tasks.get(h.taskId)?.status).toBe("open");
  });

  // docs/task-graph.md: a crew filing waits for the first mate to read it,
  // and on-request work for the first mate's go, before any start of it
  // checks its base branch (`CrewStarts.dispatchOnce`).
  it("keeps a crew filing's wait and the first mate's go ahead of the base branch choice", async () => {
    const h = await held();
    const { lines } = readers(h);
    const filed = h.supervisor.intake.plan({
      title: "Read the meter readings",
      intent: intentOf("read the meter readings"),
      repoId: "meter",
    });
    const record = h.tasks.get(filed.id);
    expect(record && h.supervisor.hostOps.baseBranchWait(record)).toEqual({ kind: "choice" });
    for (const line of lines(filed.id))
      expect(line).toMatch(/^Waiting for the first mate’s go · since /);
    h.tasks.graph.link(filed.id, h.taskId, "discovered-from", "crewmate");
    for (const line of lines(filed.id))
      expect(line).toMatch(/^Your first mate has not looked at it yet · since /);
  });

  it("redraws a held row on a presentation refresh once its project stops asking", async () => {
    const h = await held();
    const { records } = readers(h);
    const row = () => records.board().tasks.find((task) => task.id === h.taskId)?.queueWait?.line;
    expect(row()).toMatch(/^Waiting for a base branch choice · since /);
    records.refreshPresentation();
    h.repos.configure("meter", { askBaseBranch: false });
    expect(records.refreshPresentation()).toBe(true);
    expect(row()).not.toContain("base branch");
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
    // docs/i18n.md, "Saved facts": the phone words the kept note in its own language.
    expect(notes[0]?.data?.said).toEqual({ m: "taskBaseBranchHold" });
  });

  // A setting or delivery change can hold work filed long before: its wait
  // counts from when the host first held it, never from older stamps.
  const DAY = 24 * 60 * 60 * 1000;

  it("dates a hold the setting brings to older queued work from the host's first hold, never its filing", async () => {
    const h = await held();
    const { records, lines } = readers(h);
    h.repos.configure("meter", { askBaseBranch: false });
    seedTask(h.tasks, {
      id: "t-older",
      title: "Read the meter readings",
      status: "queued",
      repoId: "meter",
      shape: { kind: "implement" },
    });
    h.tasks.starts.recordGo("t-older", "firstmate", REQUESTED_GO_LINES.firstmate, false);
    vi.setSystemTime(Date.now() + 3 * DAY);
    h.repos.configure("meter", { askBaseBranch: true });
    for (const line of lines("t-older"))
      expect(line).toBe("Waiting for a base branch choice · start of wait not recorded");
    expect(records.detail("t-older").queueWait?.since).toBeUndefined();
    const heldAt = Date.now();
    await h.supervisor.watch.sweepGates(heldAt);
    await tick();
    for (const line of lines("t-older"))
      expect(line).toMatch(/^Waiting for a base branch choice · since /);
    expect(records.detail("t-older").queueWait?.since).toBe(heldAt);
  });

  it("dates a hold a delivery change brings from the host's first hold, never the earlier choice", async () => {
    const h = await held();
    const { records, lines } = readers(h);
    h.tasks.updateFields(h.taskId, { baseBranch: "release" }, "firstmate");
    vi.setSystemTime(Date.now() + 3 * DAY);
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    for (const line of lines(h.taskId))
      expect(line).toBe(
        "Waiting for its base branch to be cleared: release no longer fits · start of wait not recorded",
      );
    expect(records.detail(h.taskId).queueWait?.since).toBeUndefined();
    const heldAt = Date.now();
    await h.supervisor.watch.sweepGates(heldAt);
    await tick();
    expect(records.detail(h.taskId).queueWait?.since).toBe(heldAt);
  });

  // docs/forge.md: a start that finds nothing holding the task ends its
  // hold, so one that comes back is noted and dated again.
  it("dates a hold that comes back from its return, never the hold before it", async () => {
    const h = await held({ takesNoWorkUntilUpdated: (device) => device === "builder" });
    const { records, lines } = readers(h);
    h.tasks.placement.setDevice(h.taskId, "builder");
    const start = () =>
      h.supervisor.starts.startQueuedNow(h.taskId, { audience: "captain", direct: true });
    const firstAt = records.detail(h.taskId).queueWait?.since;
    expect(firstAt).toBeDefined();
    h.repos.configure("meter", { askBaseBranch: false });
    expect(await start()).toContain("which takes no new work until it is updated");
    await tick();
    vi.setSystemTime(Date.now() + 3 * DAY);
    h.repos.configure("meter", { askBaseBranch: true });
    for (const line of lines(h.taskId))
      expect(line).toBe("Waiting for a base branch choice · start of wait not recorded");
    const heldAt = Date.now();
    expect(await start()).toBe(m.taskBaseBranchHoldStart());
    await tick();
    expect(records.detail(h.taskId).queueWait?.since).toBe(heldAt);
    expect(
      h.tasks
        .timeline(h.taskId)
        .filter((event) => event.text === m.taskBaseBranchHold())
        .map((event) => event.at),
    ).toEqual([firstAt, heldAt]);
    expect(h.specs).toHaveLength(0);
  });

  // `CrewStarts.dispatchOnce` checks the base branch before the computer a
  // task runs on, so the captain's Start names the hold while it stands, and
  // that computer's own wait once the hold is answered.
  it("answers the captain's Start with the base branch hold before the computer it waits for", async () => {
    const h = await held({ takesNoWorkUntilUpdated: (device) => device === "builder" });
    h.tasks.placement.setDevice(h.taskId, "builder");
    const start = () =>
      h.supervisor.starts.startQueuedNow(h.taskId, { audience: "captain", direct: true });
    expect(await start()).toBe(m.taskBaseBranchHoldStart());
    await tick();
    h.tasks.updateFields(h.taskId, { useDefaultBase: true }, "firstmate");
    expect(await start()).toContain("which takes no new work until it is updated");
    await tick();
    expect(h.specs).toHaveLength(0);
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
    expect(answer).toBe(m.taskBaseBranchHoldStart());
    expect(h.specs).toHaveLength(0);
    expect(h.tasks.get(h.taskId)?.status).toBe("open");
    expect(
      h.tasks.timeline(h.taskId).filter((event) => event.text === m.taskBaseBranchHold()),
    ).toHaveLength(1);
  });

  // The ask-card journey's timeline: the hold is noted once, and each of the
  // captain's Starts is answered as a receipt of its own, never a failure.
  it("answers each of the captain's Starts with its own receipt beside the one hold note", async () => {
    const h = await held();
    const receipts = () =>
      h.events.filter((event) => event.type === "firstmate_note" && event.taskId === h.taskId);
    for (const round of [1, 2]) {
      expect(h.supervisor.hostOps.runTaskOp(h.taskId, "start-task")).toBeUndefined();
      await tick();
      expect(receipts().map((event) => event.type === "firstmate_note" && event.text)).toEqual(
        Array(round).fill(m.taskBaseBranchHoldStart()),
      );
      // docs/i18n.md, "Saved facts": each receipt is kept with its fact.
      expect(receipts().map((event) => event.type === "firstmate_note" && event.said)).toEqual(
        Array(round).fill({ m: "taskBaseBranchHoldStart" }),
      );
      expect(
        h.tasks.timeline(h.taskId).filter((event) => event.text === m.taskBaseBranchHold()),
      ).toHaveLength(1);
    }
    expect(m.taskBaseBranchHoldStart()).not.toBe(m.taskBaseBranchHold());
    expect(h.specs).toHaveLength(0);
    expect(h.tasks.get(h.taskId)?.status).toBe("open");
    expect(h.tasks.get(h.taskId)?.startNotice).toBeFalsy();
  });

  // docs/i18n.md, "Saved facts": the captain's Start again on dropped work
  // is answered with the new task's receipt, kept with its fact.
  it("answers the captain's Start again on held work with a receipt kept with its fact", async () => {
    const h = await held();
    h.tasks.close(h.taskId, { status: "dropped", reason: "cancelled", actor: "captain" });
    expect(h.supervisor.hostOps.runTaskOp(h.taskId, "start-again")).toBeUndefined();
    await tick();
    const fresh = h.tasks
      .list()
      .find((task) => task.title === "Store the meter readings" && task.id !== h.taskId);
    const receipts = h.events.filter(
      (event) => event.type === "firstmate_note" && event.taskId === fresh?.id,
    );
    expect(receipts.map((event) => event.type === "firstmate_note" && event.text)).toEqual([
      m.taskBaseBranchHoldStart(),
    ]);
    expect(receipts.map((event) => event.type === "firstmate_note" && event.said)).toEqual([
      { m: "taskBaseBranchHoldStart" },
    ]);
    expect(fresh?.status).toBe("open");
    expect(h.specs).toHaveLength(0);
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
    expect(answer).toBe(m.taskBaseBranchHoldStart());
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

  // A started task's named base branch goes with it when it moves, so a
  // repository that takes no choice refuses it; the project's own branch fits any.
  it("moves started work carrying the project's own branch to a local-only repository, and refuses a named branch there", async () => {
    const h = await held();
    seedTask(h.tasks, {
      id: "t-own",
      title: "Store the readings from main",
      status: "idle",
      repoId: "meter",
      shape: { kind: "implement", use_default_base: true },
    });
    seedTask(h.tasks, {
      id: "t-named",
      title: "Store the readings from release",
      status: "idle",
      repoId: "meter",
      shape: { kind: "implement", base_branch: "release/2.x" },
    });
    const refused = await h.supervisor.repositoryMoves.move("t-named", "local-repo", "firstmate");
    expect(refused).toEqual({
      ok: false,
      text: `${h.tasks.get("t-named")?.key} cannot move to the local-repo repository: base_branch and use_default_base apply only to work in a project whose changes go out as pull requests where it lives.`,
    });
    expect(h.tasks.get("t-named")?.repoId).toBe("meter");
    expect(h.tasks.get("t-named")?.shape?.base_branch).toBe("release/2.x");
    const moved = await h.supervisor.repositoryMoves.move("t-own", "local-repo", "firstmate");
    expect(moved.ok).toBe(true);
    expect(h.tasks.get("t-own")?.repoId).toBe("local-repo");
    expect(h.tasks.get("t-own")?.shape?.use_default_base).toBe(true);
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
  async function asking(options: { projectPolicies?: boolean } = {}) {
    const h = firstmate({ silent: true, ...options });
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
    const call = async (tool: string, input: Record<string, unknown>) =>
      (
        await toolsOf(h.specs)
          .get(tool)
          ?.execute(tool, { ...input })
      )?.content[0]?.text ?? "";
    const update = (input: Record<string, unknown>) => call("update_task", input);
    // The first mate is served its tools once its first turn runs.
    await h.agent.converse("Start the meter readings from release/2.x.");
    return { h, update, call };
  }

  // Issue #336's first ask: the choice is explicit wherever the first mate
  // files or starts work, a named branch or the project's own.
  it("records the choice create_task and spawn_crewmate name, and starts a spawn that names one", async () => {
    const { h, call } = await asking();
    const shapeOf = (title: string) =>
      h.tasks.list().find((task) => task.title === title)?.shape ?? undefined;
    await call("create_task", {
      title: "Read the readings from release",
      goal: "Read the stored meter readings.",
      repo_id: "meter",
      base_branch: "release/2.x",
    });
    expect(shapeOf("Read the readings from release")?.base_branch).toBe("release/2.x");
    await call("create_task", {
      title: "Read the readings from main",
      goal: "Read the stored meter readings.",
      repo_id: "meter",
      use_default_base: true,
    });
    expect(shapeOf("Read the readings from main")?.use_default_base).toBe(true);
    for (const [title, choice] of [
      ["Chart the readings from release", { base_branch: "release/2.x" }],
      ["Chart the readings from main", { use_default_base: true }],
    ] as const) {
      const answer = await call("spawn_crewmate", {
        title,
        goal: "Chart the stored meter readings.",
        repo_id: "meter",
        ...choice,
      });
      expect(answer).not.toContain("waits for a base branch choice");
      expect(shapeOf(title)).toMatchObject(choice);
      // It starts behind the answer, with a crewmate of its own.
      const id = h.tasks.list().find((task) => task.title === title)?.id ?? "";
      await vi.waitFor(() => {
        expect(h.tasks.get(id)?.status).toBe("active");
        expect(h.crewSpecs.filter((spec) => spec.owner === id)).toHaveLength(1);
      });
    }
  });

  it("refuses both choices at once, or either in a local-only repository, through create_task and spawn_crewmate, filing nothing", async () => {
    const { h, call } = await asking();
    const before = h.tasks.list().length;
    expect(
      await call("create_task", {
        title: "Read the readings twice",
        goal: "Read the stored meter readings.",
        repo_id: "meter",
        base_branch: "release/2.x",
        use_default_base: true,
      }),
    ).toContain("not both");
    expect(
      await call("create_task", {
        title: "Read the local readings",
        goal: "Read the stored meter readings.",
        repo_id: "local-repo",
        use_default_base: true,
      }),
    ).toContain("pull requests");
    await expect(
      call("spawn_crewmate", {
        title: "Chart the local readings",
        goal: "Chart the stored meter readings.",
        repo_id: "local-repo",
        base_branch: "release/2.x",
      }),
    ).rejects.toThrow("Nothing was spawned. base_branch and use_default_base apply only");
    expect(h.tasks.list()).toHaveLength(before);
  });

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

  // docs/forge.md: an update_task edit that leaves nothing holding the task
  // ends its hold, so a later branch that no longer fits is a hold of its
  // own, dated from its own note.
  it("dates a hold on another branch from its own note, never the branch before it", async () => {
    const { h, update } = await asking();
    // On request, so only the captain's Start below looks at it.
    seedTask(h.tasks, {
      id: "t-release",
      title: "Store the release readings",
      status: "queued",
      repoId: "meter",
      startPolicy: "on-request",
    });
    const start = () =>
      h.supervisor.starts.startQueuedNow("t-release", { audience: "captain", direct: true });
    const wait = () => {
      const record = h.tasks.get("t-release");
      return record && h.supervisor.hostOps.baseBranchWait(record);
    };
    const holdNotes = () =>
      h.tasks
        .timeline("t-release")
        .filter((event) => event.ref === "base-hold:clear")
        .map((event) => event.at);
    await update({ task: "t-release", base_branch: "release/1.x" });
    h.repos.configure("meter", { askBaseBranch: false });
    h.repos.configure("meter", { delivery: "local-only" });
    expect(await start()).toBe(m.taskBaseBranchHoldStartClear({ branch: "release/1.x" }));
    await tick();
    const firstAt = wait()?.since;
    expect(holdNotes()).toEqual([firstAt]);
    await update({ task: "t-release", base_branch: "" });
    h.repos.configure("meter", { delivery: "direct-pr" });
    await update({ task: "t-release", base_branch: "release/2.x" });
    vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60 * 1000);
    h.repos.configure("meter", { delivery: "local-only" });
    expect(wait()).toEqual({ kind: "clear", branch: "release/2.x" });
    const heldAt = Date.now();
    expect(await start()).toBe(m.taskBaseBranchHoldStartClear({ branch: "release/2.x" }));
    await tick();
    expect(wait()?.since).toBe(heldAt);
    expect(holdNotes()).toEqual([firstAt, heldAt]);
  });

  // docs/forge.md: a contribution offer's Not now that moves held work to
  // local branches ends its hold, so the hold that pull requests bring back
  // before any start is dated from its own note, never the one before it.
  it("dates a hold a contribution offer's Not now ended and pull requests brought back from its return", async () => {
    // Not now moves only work whose own delivery, or its project's, opens pull requests.
    const { h, update } = await asking({ projectPolicies: true });
    // The app's own wiring of the offer's buttons; this world reads no project host.
    const { projectContributions } = startHomeProjects({
      repos: h.repos,
      tasks: h.tasks,
      devices: () => [],
      forgeFor: () => {
        throw new Error("No project host here.");
      },
      supervisor: h.supervisor,
      broadcastEvent: () => {},
      notify: () => {},
      automationsAbout: () => 0,
      fileRulesOf: () => 0,
    });
    seedTask(h.tasks, {
      id: "t-release",
      title: "Store the release readings",
      status: "queued",
      repoId: "meter",
      startPolicy: "on-request",
    });
    const start = () =>
      h.supervisor.starts.startQueuedNow("t-release", { audience: "captain", direct: true });
    const wait = () => {
      const record = h.tasks.get("t-release");
      return record && h.supervisor.hostOps.baseBranchWait(record);
    };
    const holdNotes = () =>
      h.tasks
        .timeline("t-release")
        .filter((event) => event.ref === "base-hold:choice")
        .map((event) => event.at);
    expect(await start()).toBe(m.taskBaseBranchHoldStart());
    await tick();
    const firstAt = wait()?.since;
    expect(holdNotes()).toEqual([firstAt]);
    // The project is the captain's fork, so the offer asks where its changes go.
    h.repos.setContribution("meter", {
      upstream: {
        id: 1,
        fullName: "meter-co/meter",
        origin: "https://github.com/meter-co/meter.git",
      },
      fork: {
        id: 2,
        fullName: "meter-fan/meter",
        origin: "https://github.com/meter-fan/meter.git",
      },
      destination: null,
    });
    await projectContributions.discover("meter");
    h.supervisor.cardActions.act("card-project-contribution-meter", "not-now");
    expect(h.tasks.policiesOf(h.tasks.get("t-release"))?.delivery.value).toBe("local-only");
    vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await update({ task: "t-release", delivery: "project" });
    expect(wait()).toEqual({ kind: "choice" });
    expect(holdNotes()).toEqual([firstAt]);
    const heldAt = Date.now();
    expect(await start()).toBe(m.taskBaseBranchHoldStart());
    await tick();
    expect(wait()?.since).toBe(heldAt);
    expect(holdNotes()).toEqual([firstAt, heldAt]);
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
