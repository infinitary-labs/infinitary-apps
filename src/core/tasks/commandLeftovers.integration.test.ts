import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  LEFTOVERS_DATA_KEY,
  LET_GO_DATA_KEY,
  leftoversOf,
  letGoReportSchema,
} from "@shared/leftoverPrograms";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildTaskKeeper } from "../../../scripts/build-load-supervisor";
import { fakeCrewmate, intentOf, setup } from "../../../tests/helpers/crewHarness";
import {
  commandShell,
  killIfRunning,
  leftBy,
  leftIn,
  pidOf,
} from "../../../tests/helpers/finishedCommands";
import { alive, endedPids, MachineWorld, WAIT } from "../../../tests/helpers/leftoverStandIns";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "../helper/placedTasks";
import { IDLE_CLIENT_MS } from "../orchestrator/crewSessions";
import { readProcesses } from "../placed/processResources";
import {
  claimShellGroup,
  keepStoppedGroup,
  ShellGroups,
  shellGroupsOf,
} from "../placed/shellGroups";
import type { TaskRecord } from "../storage/taskRecords";
import { asTaskProgram, keepTaskProgramsThrough, resetTaskKeeper } from "../taskPrograms";
import {
  LeftoverPrograms,
  letGoShellsOf,
  placedLeftovers,
  placedLetGo,
  sweepLetGo,
} from "./leftoverPrograms";
import { legacyStateOf } from "./seedTask";
import type { TaskService } from "./taskService";
import { taskStopsCommand } from "./taskStops";
import { TEMP_DIR_NAME } from "./taskTemp";

// Each case starts its programs, a let-go or close reads every program's
// open files once, and the stand-in machines take two seconds to start
// from their command; a case starting four of them states its own budget.
vi.setConfig({ testTimeout: 10_000 });

/** A let-go reads every program's open files once, which a busy Mac takes seconds over. */
const LONG_WAIT = { timeout: 20_000, interval: 200 };

/** A Claude crewmate's task here whose turn ended, waiting, with its temporary folder made. */
async function waitingClaudeTask(title: string) {
  const CLAUDE_ID = "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
  const crewmate = fakeCrewmate({
    sessionId: CLAUDE_ID,
    resume: { backend: "claude", sessionId: CLAUDE_ID },
  });
  let sweeps: LeftoverPrograms | undefined;
  const harness = setup(crewmate, {
    alsoServes: ["claude"],
    bind: async (accountId) => ({ backend: "claude", accountId: accountId ?? "acct" }),
    leftovers: {
      begin: (taskId, after) => sweeps?.begin(taskId, after) ?? Promise.resolve(),
      settled: (taskId) => sweeps?.settled(taskId) ?? Promise.resolve(),
      letGo: (taskId) => sweeps?.letGo(taskId) ?? Promise.resolve(),
    },
  });
  const { supervisor, tasks, paths } = harness;
  const groups = shellGroupsOf(tasks);
  sweeps = new LeftoverPrograms({
    crewmatesDir: paths.crewmatesDir,
    tasks,
    graceMs: 2000,
    shellGroups: groups,
  });
  const { taskId } = await supervisor.intake.commission({ title, intent: intentOf(title) });
  await vi.waitFor(() => expect(crewmate.prompts.length).toBeGreaterThan(0), WAIT);
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await vi.waitFor(() => expect(legacyStateOf(tasks.get(taskId))).toBe("idle"), WAIT);
  const temp = join(paths.crewmatesDir, taskId, TEMP_DIR_NAME);
  mkdirSync(temp, { recursive: true });
  return { crewmate, supervisor, tasks, groups, sweeps, taskId, temp };
}

/**
 * The ask on the defect where a finished command left 40 programs running
 * (`commandShell`): "make sure a finished run can never leave processes
 * behind again". What a task's commands leave in their own process groups
 * ends when its run ends, wherever the program works now.
 */
describe.skipIf(process.platform === "win32")("what a task's commands left running", () => {
  /** A command of the task's, named to the app as the crew shell names it, and another shell's, in `cwd`. */
  async function leftRunning(groups: ShellGroups, taskId: string, cwd: string, left: number[]) {
    const command = commandShell(cwd);
    expect(await claimShellGroup(groups, taskId, pidOf(command))).toBe(true);
    const other = commandShell(cwd);
    await Promise.all([once(command, "exit"), once(other, "exit")]);
    const leftover = await leftBy(pidOf(command));
    left.push(leftover);
    const outsider = await leftBy(pidOf(other));
    left.push(outsider);
    return { command: pidOf(command), leftover, other: pidOf(other), outsider };
  }

  /** The timeline line the let-go wrote, once it has. */
  function letGoLineOf(tasks: Pick<TaskService, "timeline">, taskId: string) {
    return vi.waitFor(() => {
      const found = tasks
        .timeline(taskId)
        .find((event) => event.data && LET_GO_DATA_KEY in event.data);
      if (!found) throw new Error("no let-go line yet");
      return found;
    }, LONG_WAIT);
  }

  it("ends once a waiting crewmate's client here lets go", async () => {
    const { crewmate, supervisor, tasks, groups, taskId, temp } =
      await waitingClaudeTask("count the rivets");
    const left: number[] = [];
    try {
      const { command, leftover, other, outsider } = await leftRunning(groups, taskId, temp, left);

      supervisor.sessions.letGoIdleClients(Date.now() + IDLE_CLIENT_MS);
      const line = await letGoLineOf(tasks, taskId);

      expect(crewmate.detaches).toBe(1);
      expect(line.data?.[LET_GO_DATA_KEY]).toEqual({
        programs: [{ pid: leftover, name: "sleep", outcome: "ended", started: expect.any(String) }],
        stillRunning: [{ pid: outsider, name: "sleep", started: expect.any(String) }],
        holders: "checked",
      });
      expect(line.text).toBe(
        `While its crewmate waits, the app ended what its commands left running: sleep (${leftover}); its folders are still in use by sleep (${outsider}).`,
      );
      expect(await leftIn(command)).toEqual([]);
      expect(await leftIn(other)).toEqual([outsider]);
    } finally {
      for (const pid of left) killIfRunning(pid);
    }
  });

  it("keeps what a command that registered its stop left running through the let-go until the stop is dropped, and ends it at the close", async () => {
    // The rule this change proposes on the issue about leftovers (#2830): a
    // program a command leaves running lasts through the let-go when that same
    // command registered its stop.
    const { supervisor, tasks, groups, sweeps, taskId, temp } =
      await waitingClaudeTask("preview the docs site");
    const left: number[] = [];
    try {
      const dropped = commandShell(temp);
      const stopped = commandShell(temp);
      expect(await claimShellGroup(groups, taskId, pidOf(dropped))).toBe(true);
      expect(await claimShellGroup(groups, taskId, pidOf(stopped))).toBe(true);
      await Promise.all([once(dropped, "exit"), once(stopped, "exit")]);
      const ended = await leftBy(pidOf(dropped));
      left.push(ended);
      const kept = await leftBy(pidOf(stopped));
      left.push(kept);
      // The stops launcher names its own number from inside its command's
      // group; the program that command left is in the same group.
      expect(await keepStoppedGroup(groups, taskId, kept, "s1")).toBe(true);
      expect(await keepStoppedGroup(groups, taskId, ended, "s2")).toBe(true);
      // The crewmate ran stop s2 and dropped it, as the stops line tells it to
      // before a wait on the captain; what that stop missed is no longer kept.
      groups.dropStop(taskId, "s2");

      supervisor.sessions.letGoIdleClients(Date.now() + IDLE_CLIENT_MS);
      const line = await letGoLineOf(tasks, taskId);

      expect(line.data?.[LET_GO_DATA_KEY]).toEqual({
        programs: [{ pid: ended, name: "sleep", outcome: "ended", started: expect.any(String) }],
        stillRunning: [{ pid: kept, name: "sleep", started: expect.any(String) }],
        holders: "checked",
      });
      expect(await leftIn(pidOf(dropped))).toEqual([]);
      expect(await leftIn(pidOf(stopped))).toEqual([kept]);

      expect(await supervisor.settling.settle.settleTask(taskId, "discard")).toBe("Discarded.");
      await sweeps.settled(taskId);

      const close = tasks
        .timeline(taskId)
        .find((event) => event.data && LEFTOVERS_DATA_KEY in event.data);
      expect(leftoversOf(close?.data)?.programs).toEqual([
        { pid: kept, name: "sleep", outcome: "ended", started: expect.any(String) },
      ]);
      expect(await leftIn(pidOf(stopped))).toEqual([]);
    } finally {
      for (const pid of left) killIfRunning(pid);
    }
  });

  /**
   * The review of this change on #2154: a machine other work may share stays
   * running at the let-go, as at a close ("A shared machine"), when the
   * command that started it left it in its group, as `podman machine start`
   * does on a Mac, and the let-go's line does not name it.
   */
  it("leaves a shared machine a command left in its group running at the let-go, unnamed, here and on a computer that runs work", async () => {
    const { supervisor, tasks, groups, taskId, temp } = await waitingClaudeTask(
      "try the image under podman",
    );
    const here = new MachineWorld(temp, scratchDir("infinitary-let-go-machine-"));
    const root = scratchDir("infinitary-let-go-machine-placed-");
    const placed = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
    const there = new MachineWorld(placed.ensure("task-open").temp, root);
    try {
      const { stay, end } = await here.fromCommand(groups, taskId);

      supervisor.sessions.letGoIdleClients(Date.now() + IDLE_CLIENT_MS);
      const line = await letGoLineOf(tasks, taskId);

      const report = letGoReportSchema.parse(line.data?.[LET_GO_DATA_KEY]);
      expect(endedPids(report.programs)).toEqual(Object.values(end).sort());
      expect(report.stillRunning).toEqual([]);
      expect(await alive(stay)).toEqual(stay);
      expect(await alive(end)).toEqual({});

      const kept = new ShellGroups();
      const work = await there.fromCommand(kept, "task-open");
      const reportThere = await placedLetGo(placed, kept, { graceMs: 2000 })("task-open");

      expect(endedPids(reportThere.programs)).toEqual(Object.values(work.end).sort());
      expect(reportThere.stillRunning).toEqual([]);
      expect(await alive(work.stay)).toEqual(work.stay);
      expect(await alive(work.end)).toEqual({});
    } finally {
      here.end();
      there.end();
    }
  }, 40_000);

  /** The review of this change on #2154, at the close. */
  it("leaves a shared machine a command left in its group running at the close, here and on a computer that runs work", async () => {
    const { supervisor, tasks, groups, sweeps, taskId, temp } = await waitingClaudeTask(
      "try the image under podman",
    );
    const here = new MachineWorld(temp, scratchDir("infinitary-close-machine-"));
    const root = scratchDir("infinitary-close-machine-placed-");
    const placed = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
    const there = new MachineWorld(placed.ensure("task-closed").temp, root);
    try {
      const { stay, end } = await here.fromCommand(groups, taskId);

      expect(await supervisor.settling.settle.settleTask(taskId, "discard")).toBe("Discarded.");
      await sweeps.settled(taskId);

      const close = tasks
        .timeline(taskId)
        .find((event) => event.data && LEFTOVERS_DATA_KEY in event.data);
      expect(endedPids(leftoversOf(close?.data)?.programs)).toEqual(Object.values(end).sort());
      expect(await alive(stay)).toEqual(stay);
      expect(await alive(end)).toEqual({});

      placed.writeState("task-closed", { ...placed.state("task-closed"), closed: true });
      const kept = new ShellGroups();
      const work = await there.fromCommand(kept, "task-closed");
      const report = await placedLeftovers(
        placed,
        { graceMs: 2000 },
        kept,
      )("task-closed", { startedAt: Date.now() - 60_000 });

      expect(endedPids(report.programs)).toEqual(Object.values(work.end).sort());
      expect(await alive(work.stay)).toEqual(work.stay);
      expect(await alive(work.end)).toEqual({});
    } finally {
      here.end();
      there.end();
    }
  }, 40_000);

  /**
   * The review of this change on #2154: where a task's commands run in a
   * container, the let-go does not look for its folders' holders, as the close
   * does not, and leaves the container to the close.
   */
  it("names no holder of a contained task's folders at the let-go, and leaves its container, here and on a computer that runs work", async () => {
    const root = scratchDir("infinitary-let-go-contained-");
    const crewmatesDir = join(root, "crewmates");
    const temp = join(crewmatesDir, "task-open", TEMP_DIR_NAME);
    mkdirSync(temp, { recursive: true });
    const placed = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
    const tempThere = placed.ensure("task-open").temp;
    let closes = 0;
    const environments = {
      closing: async (taskId: string) =>
        taskId === "task-open"
          ? {
              name: "Docker",
              close: async () => {
                closes += 1;
              },
            }
          : undefined,
    };
    const record = {
      id: "task-open",
      key: "INF-1",
      status: "running",
      closedReason: null,
      startedAt: Date.now() - 60_000,
      worktreeDir: "",
      workspaceState: "removed",
      deviceId: null,
    } as unknown as TaskRecord;
    const notes: (Record<string, unknown> | undefined)[] = [];
    const groups = new ShellGroups();
    const sweeps = new LeftoverPrograms({
      crewmatesDir,
      graceMs: 2000,
      shellGroups: groups,
      environments,
      tasks: {
        get: (id) => (id === record.id ? record : undefined),
        note: (_id, _text, options) => notes.push(options.data),
        graph: { carrierOf: () => undefined, escalatedTo: () => [] },
      },
    });
    const left: number[] = [];
    try {
      const here = await leftRunning(groups, "task-open", temp, left);

      await sweeps.letGo("task-open");

      expect(notes).toEqual([
        expect.objectContaining({
          [LET_GO_DATA_KEY]: {
            programs: [
              { pid: here.leftover, name: "sleep", outcome: "ended", started: expect.any(String) },
            ],
            stillRunning: [],
            holders: "checked",
          },
        }),
      ]);
      expect(await leftIn(here.other)).toEqual([here.outsider]);

      const kept = new ShellGroups();
      const there = await leftRunning(kept, "task-open", tempThere, left);
      const report = await placedLetGo(placed, kept, { graceMs: 2000, environments })("task-open");

      expect(report).toEqual({
        programs: [
          { pid: there.leftover, name: "sleep", outcome: "ended", started: expect.any(String) },
        ],
        stillRunning: [],
        holders: "checked",
      });
      expect(await leftIn(there.other)).toEqual([there.outsider]);
      expect(closes).toBe(0);
    } finally {
      for (const pid of left) killIfRunning(pid);
    }
  }, 20_000);

  /**
   * The review of this change on #2154: a task carried on by another hands
   * it its registered stops, so the group whose command registered one goes
   * on with it, under the stop's new id there, and the successor's own wait
   * keeps it, here and on a computer that runs work.
   */
  it("hands the group of a handed stop to the task that carries the work on, and ends the rest", async () => {
    const root = scratchDir("infinitary-let-go-handed-");
    const left: number[] = [];
    /** A command of `owner`'s that leaves one program running in its group, which it returns. */
    const command = async (groups: ShellGroups, owner: string) => {
      const shell = commandShell(root);
      expect(await claimShellGroup(groups, owner, pidOf(shell))).toBe(true);
      await once(shell, "exit");
      const pid = await leftBy(pidOf(shell));
      left.push(pid);
      return pid;
    };
    /** `first`'s stop of the program `pid`, after `next`'s own stop, so it is s1 there and s2 at `next`. */
    const stops = (groups: ShellGroups, first: string, next: string, pid: number) => {
      taskStopsCommand(next, Date.now).add({ label: "the next task's own", command: "true" });
      taskStopsCommand(first, Date.now).add({ label: "the preview", command: `kill ${pid}` });
      return keepStoppedGroup(groups, "task-first", pid, "s1");
    };
    try {
      // At the home.
      const crewmatesDir = join(root, "crewmates");
      const records = new Map<string, TaskRecord>([
        [
          "task-first",
          {
            id: "task-first",
            key: "INF-1",
            status: "done",
            closedReason: "superseded",
            startedAt: Date.now() - 60_000,
            worktreeDir: "",
            workspaceState: "removed",
            deviceId: null,
          } as unknown as TaskRecord,
        ],
        [
          "task-next",
          {
            id: "task-next",
            key: "INF-2",
            status: "running",
            startedAt: Date.now() - 60_000,
            worktreeDir: "",
            workspaceState: "removed",
            deviceId: null,
          } as unknown as TaskRecord,
        ],
      ]);
      const notes: (Record<string, unknown> | undefined)[] = [];
      const groups = new ShellGroups();
      const sweeps = new LeftoverPrograms({
        crewmatesDir,
        graceMs: 2000,
        shellGroups: groups,
        tasks: {
          get: (id) => records.get(id),
          note: (_id, _text, options) => notes.push(options.data),
          graph: {
            carrierOf: (id) => records.get(id === "task-first" ? "task-next" : id),
            escalatedTo: () => [],
          },
        },
      });
      const preview = await command(groups, "task-first");
      const other = await command(groups, "task-first");
      const here = {
        first: join(crewmatesDir, "task-first"),
        next: join(crewmatesDir, "task-next"),
      };
      expect(await stops(groups, here.first, here.next, preview)).toBe(true);

      await sweeps.begin("task-first");

      expect(leftoversOf(notes[0])).toMatchObject({
        programs: [{ pid: other, name: "sleep", outcome: "ended", started: expect.any(String) }],
        handed: 1,
        handedTo: "INF-2",
      });
      expect(await alive({ preview, other })).toEqual({ preview });
      await sweeps.letGo("task-next");
      expect(await alive({ preview })).toEqual({ preview });
      // The successor ran the stop itself and dropped it under its own id.
      groups.dropStop("task-next", "s2");
      await sweeps.letGo("task-next");
      expect(letGoReportSchema.parse(notes.at(-1)?.[LET_GO_DATA_KEY]).programs).toEqual([
        { pid: preview, name: "sleep", outcome: "ended", started: expect.any(String) },
      ]);

      // On a computer that runs work, where the successor's close runs the stop.
      const placed = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
      const first = placed.ensure("task-first");
      const next = placed.ensure("task-next");
      placed.writeState("task-first", { ...placed.state("task-first"), closed: true });
      const kept = new ShellGroups();
      const previewThere = await command(kept, "task-first");
      const otherThere = await command(kept, "task-first");
      expect(await stops(kept, first.root, next.root, previewThere)).toBe(true);
      const close = placedLeftovers(placed, { graceMs: 2000 }, kept);

      const report = await close("task-first", {
        carriedTo: { task: "task-next", key: "INF-2" },
        startedAt: Date.now() - 60_000,
      });

      expect(report).toMatchObject({
        programs: [
          { pid: otherThere, name: "sleep", outcome: "ended", started: expect.any(String) },
        ],
        handed: 1,
        handedTo: "INF-2",
      });
      expect(await alive({ previewThere, otherThere })).toEqual({ previewThere });
      expect((await placedLetGo(placed, kept, { graceMs: 2000 })("task-next")).programs).toEqual(
        [],
      );
      expect(await alive({ previewThere })).toEqual({ previewThere });
      placed.writeState("task-next", { ...placed.state("task-next"), closed: true });
      expect(
        (await close("task-next", { startedAt: Date.now() - 60_000 })).stops.map(
          ({ label, outcome }) => [label, outcome],
        ),
      ).toEqual([
        ["the preview", "ran"],
        ["the next task's own", "ran"],
      ]);
      expect(await alive({ previewThere })).toEqual({});
    } finally {
      for (const pid of left) killIfRunning(pid);
    }
  }, 30_000);

  it("ends at its close though it holds none of the task's folders, here and on a computer that runs work", async () => {
    const crewmate = fakeCrewmate();
    let sweeps: LeftoverPrograms | undefined;
    const harness = setup(crewmate, {
      leftovers: {
        begin: (taskId, after) => sweeps?.begin(taskId, after) ?? Promise.resolve(),
        settled: (taskId) => sweeps?.settled(taskId) ?? Promise.resolve(),
      },
    });
    const { supervisor, tasks, paths } = harness;
    const groups = shellGroupsOf(tasks);
    sweeps = new LeftoverPrograms({
      crewmatesDir: paths.crewmatesDir,
      tasks,
      graceMs: 2000,
      shellGroups: groups,
    });
    const { taskId } = await supervisor.intake.commission({
      title: "check the installer on a scratch machine",
      intent: intentOf("check the installer on a scratch machine"),
    });
    await vi.waitFor(() => expect(tasks.get(taskId)?.startedAt).not.toBeNull(), WAIT);
    await vi.waitFor(() => expect(crewmate.prompts.length).toBeGreaterThan(0), WAIT);
    crewmate.finishPrompt();
    await vi.waitFor(() => expect(legacyStateOf(tasks.get(taskId))).toBe("idle"), WAIT);
    const root = scratchDir("infinitary-leftover-groups-");
    const left: number[] = [];
    try {
      const here = await leftRunning(groups, taskId, root, left);

      expect(await supervisor.settling.settle.settleTask(taskId, "discard")).toBe("Discarded.");
      await sweeps.settled(taskId);

      const line = tasks
        .timeline(taskId)
        .find((event) => event.data && LEFTOVERS_DATA_KEY in event.data);
      expect(leftoversOf(line?.data)).toEqual({
        stops: [],
        programs: [
          { pid: here.leftover, name: "sleep", outcome: "ended", started: expect.any(String) },
        ],
        holders: "checked",
      });
      expect(line?.text).toBe(`Leftovers at close: sleep (${here.leftover}) ended.`);
      expect(await leftIn(here.command)).toEqual([]);
      expect(await leftIn(here.other)).toEqual([here.outsider]);

      // On a computer that runs work, whose groups stay kept for its whole run.
      const placed = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
      placed.ensure("task-closed");
      placed.writeState("task-closed", { ...placed.state("task-closed"), closed: true });
      const kept = new ShellGroups();
      const there = await leftRunning(kept, "task-closed", root, left);
      const report = await placedLeftovers(
        placed,
        { graceMs: 2000 },
        kept,
      )("task-closed", {
        startedAt: Date.now() - 60_000,
      });
      expect(report).toEqual({
        stops: [],
        programs: [
          { pid: there.leftover, name: "sleep", outcome: "ended", started: expect.any(String) },
        ],
        holders: "checked",
      });
      expect(await leftIn(there.command)).toEqual([]);
      expect(await leftIn(there.other)).toEqual([there.outsider]);
    } finally {
      for (const pid of left) killIfRunning(pid);
    }
  });
});

/**
 * On Linux every crew program runs under the keeper (docs/helper/leftover-parent.md), so what a
 * Claude client's command leaves running is the keeper's child, below the app, until the client
 * exits. The let-go and the close, which each wait for the client to exit, still end it: the
 * computer where 40 such programs outlived their run was a Linux one (#2830).
 */
describe.runIf(process.platform === "linux")("what a command left running under the keeper", () => {
  beforeAll(async () => {
    buildTaskKeeper();
    await keepTaskProgramsThrough({
      packaged: false,
      resourcesDir: "",
      appDir: resolve(__dirname, "../../.."),
    });
  });
  afterAll(resetTaskKeeper);

  // A client as the app starts Claude's (`claudeClientProcess.ts`): it starts each command's
  // shell in a group of its own and exits once its input ends.
  const CLIENT = `
    const shell = require("node:child_process").spawn(
      "bash", ["-c", "read -t 2 < <(exec sleep 600)"], { detached: true, stdio: "ignore" });
    process.stdout.write(shell.pid + "\\n");
    process.stdin.on("end", () => process.exit(0)).resume();
  `;

  it("ends at the let-go once the client that ran the command has exited", async () => {
    const taskId = "task-under-keeper";
    const groups = new ShellGroups();
    const folder = scratchDir("infinitary-keeper-let-go-");
    const client = asTaskProgram(process.execPath, ["-e", CLIENT]);
    expect(client.kept).toBe(true);
    const child = spawn(client.file, client.args, {
      cwd: folder,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let leftover: number | undefined;
    try {
      const [said] = await once(child.stdout, "data");
      const command = Number(String(said).trim());
      expect(await claimShellGroup(groups, taskId, command)).toBe(true);
      leftover = await vi.waitFor(() => leftBy(command), WAIT);
      const parent = (await readProcesses())?.find((row) => row.pid === leftover)?.parent;
      expect(readFileSync(`/proc/${parent}/comm`, "utf8").trim()).toBe("infinitary-keep");

      child.stdin.end();
      await once(child, "exit");
      const report = await sweepLetGo({
        shells: letGoShellsOf(groups, taskId),
        folders: [folder],
        graceMs: 2000,
      });

      expect(report).toEqual({
        programs: [{ pid: leftover, name: "sleep", outcome: "ended", started: expect.any(String) }],
        stillRunning: [],
        holders: "checked",
      });
      expect(await leftIn(command)).toEqual([]);
    } finally {
      child.kill("SIGKILL");
      if (leftover !== undefined) killIfRunning(leftover);
    }
  });

  it("ends at the close once the client that ran the command has exited", async () => {
    const { crewmate, supervisor, tasks, groups, sweeps, taskId, temp } =
      await waitingClaudeTask("serve the docs preview");
    const client = asTaskProgram(process.execPath, ["-e", CLIENT]);
    const child = spawn(client.file, client.args, {
      cwd: temp,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let exited = false;
    const exit = once(child, "exit").then(() => {
      exited = true;
    });
    // As Claude's session does: the dispose ends the client's input, and the
    // session is closed once the client has exited.
    const dispose = crewmate.dispose;
    Object.assign(crewmate, {
      dispose: () => {
        child.stdin.end();
        dispose();
      },
      closed: () => exit,
    });
    let exitedWhenSweepBegan: boolean | undefined;
    const begin = sweeps.begin.bind(sweeps);
    vi.spyOn(sweeps, "begin").mockImplementation((id, after) =>
      begin(
        id,
        Promise.resolve(after).then(() => {
          exitedWhenSweepBegan = exited;
        }),
      ),
    );
    let leftover: number | undefined;
    try {
      const [said] = await once(child.stdout, "data");
      const command = Number(String(said).trim());
      expect(await claimShellGroup(groups, taskId, command)).toBe(true);
      leftover = await vi.waitFor(() => leftBy(command), WAIT);
      const parent = (await readProcesses())?.find((row) => row.pid === leftover)?.parent;
      expect(readFileSync(`/proc/${parent}/comm`, "utf8").trim()).toBe("infinitary-keep");

      expect(await supervisor.settling.settle.settleTask(taskId, "discard")).toBe("Discarded.");
      await sweeps.settled(taskId);

      expect(exitedWhenSweepBegan).toBe(true);
      const close = tasks
        .timeline(taskId)
        .find((event) => event.data && LEFTOVERS_DATA_KEY in event.data);
      expect(leftoversOf(close?.data)?.programs).toEqual([
        { pid: leftover, name: "sleep", outcome: "ended", started: expect.any(String) },
      ]);
      expect(await leftIn(command)).toEqual([]);
    } finally {
      child.kill("SIGKILL");
      if (leftover !== undefined) killIfRunning(leftover);
    }
  });
});
