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
import { endShellLeftovers } from "../placed/folderHolders";
import { readProcesses } from "../placed/processResources";
import {
  claimShellGroup,
  keepStoppedGroup,
  ShellGroups,
  shellGroupsOf,
} from "../placed/shellGroups";
import type { TaskRecord } from "../storage/taskRecords";
import { asTaskProgram, keepTaskProgramsThrough, resetTaskKeeper } from "../taskPrograms";
import { LeftoverPrograms, letGoShellsOf, placedLetGo, sweepLetGo } from "./leftoverPrograms";
import { legacyStateOf } from "./seedTask";
import type { TaskService } from "./taskService";
import { TEMP_DIR_NAME } from "./taskTemp";

// Each budget is five times its case's fastest of three runs on a Mac,
// rounded up to 5 s (docs/test-cohorts/command-leftovers.md); a case that
// takes longer than the file's states its own.
vi.setConfig({ testTimeout: 20_000 });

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
 * ends once its waiting crewmate's client lets go, wherever the program
 * works now.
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
  }, 35_000);

  /**
   * The review of this change on #2154: a program in a command's group whose
   * name the let-go could not read may be a machine other work shares, and
   * one that cannot be told counts as shared ("A shared machine"), so it stays
   * running.
   */
  it("leaves a program in a command's group running when its name could not be read", async () => {
    const groups = new ShellGroups();
    const folder = scratchDir("infinitary-let-go-unnamed-");
    const command = commandShell(folder);
    let leftover: number | undefined;
    try {
      expect(await claimShellGroup(groups, "task-open", pidOf(command))).toBe(true);
      await once(command, "exit");
      leftover = await leftBy(pidOf(command));
      const shells = letGoShellsOf(groups, "task-open");

      // What the name reading answers when ps fails or passes its time limit
      // on a Mac, or Windows gives no answer.
      const unread = async () => new Map<number, string>();
      expect(await endShellLeftovers(shells, [folder], { graceMs: 2000, names: unread })).toEqual(
        [],
      );
      expect(await leftIn(pidOf(command))).toEqual([leftover]);

      expect(await endShellLeftovers(shells, [folder], { graceMs: 2000 })).toEqual([
        { pid: leftover, name: "sleep", outcome: "ended", started: expect.any(String) },
      ]);
      expect(await leftIn(pidOf(command))).toEqual([]);
    } finally {
      if (leftover !== undefined) killIfRunning(leftover);
    }
  });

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
  }, 25_000);
});

/**
 * On Linux every crew program runs under the keeper (docs/helper/leftover-parent.md), so what a
 * Claude client's command leaves running is the keeper's child, below the app, until the client
 * exits. The let-go, which waits for the client to exit, still ends it: the computer where 40
 * such programs outlived their run was a Linux one (#2830).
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
});
