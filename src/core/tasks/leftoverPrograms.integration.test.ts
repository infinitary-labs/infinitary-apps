import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { englishOf, type Said } from "@shared/i18n/said";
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
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "../helper/placedTasks";
import { IDLE_CLIENT_MS } from "../orchestrator/crewSessions";
import { readProcesses } from "../placed/processResources";
import { processRoots } from "../placed/processRoots";
import {
  claimShellGroup,
  keepStoppedGroup,
  ShellGroups,
  shellGroupsOf,
} from "../placed/shellGroups";
import type { TaskRecord } from "../storage/taskRecords";
import { asTaskProgram, keepTaskProgramsThrough, resetTaskKeeper } from "../taskPrograms";
import { KeptRunning, runKeptJobHere } from "./keptRunning";
import { KEPT_INDEX_DIR, KEPT_LEFTOVERS_FILE, keepLeftovers } from "./leftBehind";
import {
  LeftoverPrograms,
  leftBehindHere,
  letGoShellsOf,
  placedLeftovers,
  placedLetGo,
  sweepLeftovers,
  sweepLetGo,
} from "./leftoverPrograms";
import { legacyStateOf } from "./seedTask";
import type { TaskService } from "./taskService";
import { readStops, taskStopsCommand } from "./taskStops";
import { TEMP_DIR_NAME } from "./taskTemp";

/** A note as an agent reads it: its words, or its fact's English. */
const words = (line: string | Said): string => (typeof line === "string" ? line : englishOf(line));

const exec = promisify(execFile);

// Measured on the Mac mini: the discard about 1.2 s and the guards about
// 2.5 s, most of it the two-second wait that puts a program before the
// task's start; a 10 s budget covers the slower case several times over.
vi.setConfig({ testTimeout: 10_000 });

/**
 * Each wait names its own window, and every read in it is asynchronous with
 * a time limit of its own: a poll that blocked the test's thread once let a
 * wait that could not pass run to the load clock's wall cap instead of
 * failing at its window with what it saw.
 */
const WAIT = { timeout: 5_000, interval: 100 };
/** A let-go reads every program's open files once, which a busy Mac takes seconds over. */
const LONG_WAIT = { timeout: 20_000, interval: 200 };
const READ = { encoding: "utf8" as const, timeout: 2_000 };

async function stateOf(pid: number): Promise<string> {
  try {
    return (await exec("/bin/ps", ["-o", "stat=", "-p", String(pid)], READ)).stdout.trim();
  } catch {
    return "";
  }
}

/** Whether a program with this number is still running (a zombie counts as gone). */
async function running(pid: number): Promise<boolean> {
  const state = await stateOf(pid);
  return state !== "" && !state.startsWith("Z");
}

/**
 * Starts a program the system adopts, as `qemu -daemonize` or a backgrounded
 * `tart run` is: the shell that starts it exits at once, so ending the
 * crewmate's session and its shell commands never reaches it. `ownGroup`
 * gives it a process group of its own, as a heavy run's is.
 */
async function detached(
  script: string,
  cwd: string,
  pidFile: string,
  ownGroup = false,
): Promise<number> {
  if (ownGroup) {
    // `set -m` gives no group of its own where the shell has no terminal
    // (dash on Linux ignores it), so a short-lived Node starts the program
    // in a session of its own (setsid on both systems) and exits.
    const starter = `const c = require("node:child_process").spawn("/bin/sh", ["-c", process.argv[1]], { detached: true, stdio: "ignore" }); require("node:fs").writeFileSync(process.argv[2], String(c.pid)); c.unref();`;
    await exec(process.execPath, ["-e", starter, script, pidFile], { cwd, timeout: 2_000 });
  } else {
    const start = `(${script} </dev/null >/dev/null 2>&1 & echo $! > "$1")`;
    await exec("/bin/sh", ["-c", start, "sh", pidFile], { cwd, timeout: 2_000 });
  }
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  // Its number is known before the background shell has run `exec`: the
  // program counts as started once the system names it sleep.
  await vi.waitFor(async () => {
    const { stdout } = await exec("/bin/ps", ["-o", "comm=", "-p", String(pid)], READ);
    expect(stdout.trim()).toMatch(/(^|\/)sleep$/);
  }, WAIT);
  return pid;
}

function killAll(pids: readonly number[]): void {
  for (const pid of pids)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone, as the close left it.
    }
}

describe("a closed task's leftover programs", () => {
  /**
   * INF-3447's approved plan, piece 1, done criterion 8: a discarded task's
   * close ends a real program it left holding a file in its temporary
   * folder, runs its registered stop, which ends a second real program, and
   * names both on the task's timeline.
   */
  it("runs its stop, ends the program holding its temporary folder, and names both", async () => {
    const crewmate = fakeCrewmate();
    let sweeps: LeftoverPrograms | undefined;
    const harness = setup(crewmate, {
      leftovers: {
        begin: (taskId, after) => sweeps?.begin(taskId, after) ?? Promise.resolve(),
        settled: (taskId) => sweeps?.settled(taskId) ?? Promise.resolve(),
      },
    });
    const { supervisor, tasks, paths } = harness;
    sweeps = new LeftoverPrograms({ crewmatesDir: paths.crewmatesDir, tasks, graceMs: 2000 });
    const { taskId } = await supervisor.intake.commission({
      title: "check the installer on a scratch machine",
      intent: intentOf("check the installer on a scratch machine"),
    });
    await vi.waitFor(() => expect(tasks.get(taskId)?.startedAt).not.toBeNull(), WAIT);
    await vi.waitFor(() => expect(crewmate.prompts.length).toBeGreaterThan(0), WAIT);
    crewmate.finishPrompt();
    await vi.waitFor(() => expect(legacyStateOf(tasks.get(taskId))).toBe("idle"), WAIT);

    const taskFolder = join(paths.crewmatesDir, taskId);
    const temp = join(taskFolder, TEMP_DIR_NAME);
    mkdirSync(temp, { recursive: true });
    const elsewhere = scratchDir("infinitary-leftover-elsewhere-");
    const pids: number[] = [];
    try {
      // A program that holds a log in the temporary folder and works there.
      const holder = await detached(
        `exec sleep 300 3>>"${join(temp, "machine.log")}"`,
        temp,
        join(elsewhere, "holder.pid"),
      );
      pids.push(holder);
      // A second program that holds nothing of the task's, stopped only by its registered stop.
      const vmPid = join(elsewhere, "vm.pid");
      const machine = await detached("exec sleep 301", elsewhere, vmPid);
      pids.push(machine);
      expect(await running(holder)).toBe(true);
      expect(await running(machine)).toBe(true);
      taskStopsCommand(taskFolder, Date.now).add({
        label: "scratch machine",
        command: `kill "$(cat '${vmPid}')"`,
        cwd: elsewhere,
      });

      expect(await supervisor.settling.settle.settleTask(taskId, "discard")).toBe("Discarded.");
      await sweeps.settled(taskId);

      // What the sweep saw first, so a miss says what it found.
      const line = tasks
        .timeline(taskId)
        .find((event) => event.data && LEFTOVERS_DATA_KEY in event.data);
      expect(leftoversOf(line?.data)).toEqual({
        stops: [{ label: "scratch machine", outcome: "ran" }],
        programs: [{ pid: holder, name: "sleep", outcome: "ended", started: expect.any(String) }],
        holders: "checked",
      });
      expect(line?.text).toBe(
        `Leftovers at close: stop "scratch machine" ran; sleep (${holder}) ended.`,
      );
      await vi.waitFor(async () => expect(await running(machine)).toBe(false), WAIT);
      await vi.waitFor(async () => expect(await running(holder)).toBe(false), WAIT);
    } finally {
      killAll(pids);
    }
  });

  /**
   * The plan's criterion 3 and the review of piece 1: a holder another
   * task still open declared as its own heavy run, and a program already
   * running before the task started, are never this task's leftovers.
   */
  it("leaves a program another open task owns and one that predates the task", async () => {
    const root = scratchDir("infinitary-leftover-guards-");
    const crewmatesDir = join(root, "crewmates");
    const temp = join(crewmatesDir, "task-closed", TEMP_DIR_NAME);
    mkdirSync(temp, { recursive: true });
    const world = new GuardWorld(temp, root);
    try {
      const { before, owned, left, startedAt } = await world.start();
      const records = new Map<string, TaskRecord>([
        [
          "task-closed",
          {
            id: "task-closed",
            key: "INF-1",
            status: "dropped",
            closedReason: "discarded",
            startedAt,
            worktreeDir: "",
            workspaceState: "removed",
            deviceId: null,
          } as unknown as TaskRecord,
        ],
        ["task-open", { id: "task-open", key: "INF-2", status: "open" } as unknown as TaskRecord],
      ]);
      const notes: { text: string; data?: Record<string, unknown> }[] = [];
      const sweeps = new LeftoverPrograms({
        crewmatesDir,
        graceMs: 2000,
        tasks: {
          get: (id) => records.get(id),
          note: (_id, text, options) =>
            notes.push({ text: words(text), ...(options.data ? { data: options.data } : {}) }),
          graph: { carrierOf: (id) => records.get(id), escalatedTo: () => [] },
        },
      });
      await sweeps.begin("task-closed");

      expect(leftoversOf(notes[0]?.data)).toEqual({
        stops: [],
        programs: [{ pid: left, name: "sleep", outcome: "ended", started: expect.any(String) }],
        holders: "checked",
      });
      await vi.waitFor(async () => expect(await running(left)).toBe(false), WAIT);
      expect(await running(before)).toBe(true);
      expect(await running(owned)).toBe(true);
    } finally {
      world.end();
    }
  });

  /**
   * The same guards on a computer that runs work (plan criterion 6 and the
   * review of piece 1): its close order's sweep reads the start time the
   * home sent and the tasks still open there.
   */
  it("leaves the same programs on a computer that runs work", async () => {
    const root = scratchDir("infinitary-leftover-placed-");
    const tasks = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
    const closed = tasks.ensure("task-closed");
    tasks.ensure("task-open");
    tasks.writeState("task-closed", { ...tasks.state("task-closed"), closed: true });
    const world = new GuardWorld(closed.temp, root);
    try {
      const { before, owned, left, startedAt } = await world.start();
      const report = await placedLeftovers(tasks, { graceMs: 2000 })("task-closed", { startedAt });

      expect(report).toEqual({
        stops: [],
        programs: [{ pid: left, name: "sleep", outcome: "ended", started: expect.any(String) }],
        holders: "checked",
      });
      await vi.waitFor(async () => expect(await running(left)).toBe(false), WAIT);
      expect(await running(before)).toBe(true);
      expect(await running(owned)).toBe(true);
    } finally {
      world.end();
    }
  });

  /**
   * INF-19949's goal, after a close ended Docker Desktop's virtual machine
   * and every container in it: closing or moving a task never ends a machine
   * other work shares, while each other holder still ends whoever started it
   * (the captain's answer on the review of INF-3447's piece 1).
   */
  it("leaves a shared virtual machine running at a close, and ends the task's own", async () => {
    const root = scratchDir("infinitary-leftover-shared-");
    const crewmatesDir = join(root, "crewmates");
    const temp = join(crewmatesDir, "task-closed", TEMP_DIR_NAME);
    mkdirSync(temp, { recursive: true });
    const world = new MachineWorld(temp, root);
    try {
      const { startedAt, stay, end } = await world.start();
      const record = {
        id: "task-closed",
        key: "INF-1",
        status: "done",
        closedReason: "merged",
        startedAt,
        worktreeDir: "",
        workspaceState: "removed",
        deviceId: null,
      } as unknown as TaskRecord;
      const notes: (Record<string, unknown> | undefined)[] = [];
      const sweeps = new LeftoverPrograms({
        crewmatesDir,
        graceMs: 2000,
        tasks: {
          get: (id) => (id === record.id ? record : undefined),
          note: (_id, _text, options) => notes.push(options.data),
          graph: { carrierOf: () => undefined, escalatedTo: () => [] },
        },
      });
      await sweeps.begin("task-closed");

      expect(await alive(stay)).toEqual(stay);
      expect(await alive(end)).toEqual({});
      expect(endedPids(leftoversOf(notes[0])?.programs)).toEqual(Object.values(end).sort());
    } finally {
      world.end();
    }
  });

  it("leaves a shared virtual machine running when an open task moves off a computer", async () => {
    const root = scratchDir("infinitary-leftover-shared-move-");
    const tasks = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
    const world = new MachineWorld(tasks.ensure("task-moved").temp, root);
    try {
      const { startedAt, stay, end } = await world.start();
      const report = await placedLeftovers(tasks, { graceMs: 2000 })("task-moved", {
        startedAt,
        keeps: "keep",
      });

      expect(await alive(stay)).toEqual(stay);
      expect(await alive(end)).toEqual({});
      expect(endedPids(report.programs)).toEqual(Object.values(end).sort());
    } finally {
      world.end();
    }
  });

  /**
   * The captain's answer on the review of piece 1: a task carried on by
   * another still loses its folders, so what holds them ends, while its
   * registered stops go to the task that carries the work on, here and on
   * a computer that runs work.
   */
  it("ends what holds a carried-on task's folders and hands its stops on", async () => {
    const root = scratchDir("infinitary-leftover-carried-");
    const pids: number[] = [];
    const STOP = { label: "scratch machine", command: "tart stop inf-scratch" };
    try {
      // At the home: the successor is open.
      const crewmatesDir = join(root, "crewmates");
      const temp = join(crewmatesDir, "task-first", TEMP_DIR_NAME);
      mkdirSync(temp, { recursive: true });
      taskStopsCommand(join(crewmatesDir, "task-first"), Date.now).add(STOP);
      const holder = await detached("exec sleep 305", temp, join(root, "home.pid"));
      pids.push(holder);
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
        ["task-next", { id: "task-next", key: "INF-2", status: "open" } as unknown as TaskRecord],
      ]);
      const notes: { text: string; data?: Record<string, unknown> }[] = [];
      const sweeps = new LeftoverPrograms({
        crewmatesDir,
        graceMs: 2000,
        tasks: {
          get: (id) => records.get(id),
          note: (_id, text, options) =>
            notes.push({ text: words(text), ...(options.data ? { data: options.data } : {}) }),
          graph: {
            carrierOf: (id) => records.get(id === "task-first" ? "task-next" : id),
            escalatedTo: () => [],
          },
        },
      });
      await sweeps.begin("task-first");
      expect(leftoversOf(notes[0]?.data)).toEqual({
        stops: [],
        programs: [{ pid: holder, name: "sleep", outcome: "ended", started: expect.any(String) }],
        holders: "checked",
        handed: 1,
        handedTo: "INF-2",
      });
      expect(notes[0]?.text).toBe(
        `Leftovers at close: its stop went to INF-2; sleep (${holder}) ended.`,
      );
      expect(readStops(join(crewmatesDir, "task-next")).stops.map((stop) => stop.label)).toEqual([
        STOP.label,
      ]);
      await vi.waitFor(async () => expect(await running(holder)).toBe(false), WAIT);

      // On a computer that runs work: the home names the carrying task there.
      const tasks = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
      const first = tasks.ensure("task-first");
      const next = tasks.ensure("task-next");
      tasks.writeState("task-first", { ...tasks.state("task-first"), closed: true });
      taskStopsCommand(first.root, Date.now).add(STOP);
      const there = await detached("exec sleep 306", first.temp, join(root, "there.pid"));
      pids.push(there);
      const report = await placedLeftovers(tasks, { graceMs: 2000 })("task-first", {
        carriedTo: { task: "task-next", key: "INF-2" },
        startedAt: Date.now() - 60_000,
      });
      expect(report).toEqual({
        stops: [],
        programs: [{ pid: there, name: "sleep", outcome: "ended", started: expect.any(String) }],
        holders: "checked",
        handed: 1,
        handedTo: "INF-2",
      });
      expect(readStops(next.root).stops.map((stop) => stop.label)).toEqual([STOP.label]);
      await vi.waitFor(async () => expect(await running(there)).toBe(false), WAIT);
    } finally {
      killAll(pids);
    }
  });

  /**
   * The re-review of piece 1: stops handed to a successor before it started
   * stay in its folder at the home, so when it then ran on a computer that
   * runs work, its close at the home still runs them; its folders there are
   * swept there, not here.
   */
  it("runs stops handed to a successor that then ran on another computer", async () => {
    const root = scratchDir("infinitary-leftover-moved-");
    const crewmatesDir = join(root, "crewmates");
    const marker = join(root, "machine-stopped");
    const records = new Map<string, TaskRecord>([
      [
        "task-first",
        {
          id: "task-first",
          key: "INF-1",
          status: "dropped",
          closedReason: "superseded",
          startedAt: Date.now() - 60_000,
          worktreeDir: "",
          workspaceState: "removed",
          deviceId: null,
        } as unknown as TaskRecord,
      ],
      [
        "task-next",
        { id: "task-next", key: "INF-2", status: "open", deviceId: null } as unknown as TaskRecord,
      ],
    ]);
    const notes: { id: string; text: string; data?: Record<string, unknown> }[] = [];
    const sweeps = new LeftoverPrograms({
      crewmatesDir,
      graceMs: 2000,
      tasks: {
        get: (id) => records.get(id),
        note: (id, text, options) =>
          notes.push({ id, text: words(text), ...(options.data ? { data: options.data } : {}) }),
        graph: {
          carrierOf: (id) => records.get(id === "task-first" ? "task-next" : id),
          escalatedTo: () => [],
        },
      },
    });
    taskStopsCommand(join(crewmatesDir, "task-first"), Date.now).add({
      label: "scratch machine",
      command: `touch '${marker}'`,
    });
    await sweeps.begin("task-first");
    expect(readStops(join(crewmatesDir, "task-next")).stops.map((stop) => stop.label)).toEqual([
      "scratch machine",
    ]);

    // The successor starts on a computer that runs work, then closes.
    records.set("task-next", {
      id: "task-next",
      key: "INF-2",
      status: "done",
      closedReason: "finished",
      startedAt: Date.now() - 30_000,
      worktreeDir: "",
      workspaceState: "removed",
      deviceId: "mini",
    } as unknown as TaskRecord);
    await sweeps.begin("task-next");

    const line = notes.find((note) => note.id === "task-next");
    expect(leftoversOf(line?.data)).toEqual({
      stops: [{ label: "scratch machine", outcome: "ran" }],
      programs: [],
      holders: "checked",
    });
    expect(readFileSync(marker, "utf8")).toBe("");
    expect(readStops(join(crewmatesDir, "task-next")).stops).toEqual([]);
  });
});

/**
 * Three programs holding a closed task's folder: one opened there before
 * the task started, one in a group the open task "task-open" declared, and
 * one the task left, which alone is its leftover.
 */
class GuardWorld {
  private readonly pids: number[] = [];
  private release = () => {};

  constructor(
    private readonly folder: string,
    private readonly root: string,
  ) {}

  async start(): Promise<{ before: number; owned: number; left: number; startedAt: number }> {
    // Opened in the folder before the task started, as a terminal would be.
    const before = await this.program("exec sleep 302", "before");
    // Birth stamps count whole seconds: the task starts two seconds later.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const startedAt = Date.now();
    const owned = await this.program("exec sleep 303", "owned", true);
    this.release = processRoots.addGroup(owned, "task-open", "declared");
    const left = await this.program("exec sleep 304", "left");
    return { before, owned, left, startedAt };
  }

  end(): void {
    this.release();
    killAll(this.pids);
  }

  private async program(script: string, name: string, ownGroup = false): Promise<number> {
    const pid = await detached(script, this.folder, join(this.root, `${name}.pid`), ownGroup);
    this.pids.push(pid);
    return pid;
  }
}

/** Those of the programs still running, by the name the test gave them. */
async function alive(pids: Record<string, number>): Promise<Record<string, number>> {
  const still: Record<string, number> = {};
  for (const [name, pid] of Object.entries(pids)) if (await running(pid)) still[name] = pid;
  return still;
}

const endedPids = (programs: readonly { pid: number; outcome: string }[] = []): number[] =>
  programs
    .filter(({ outcome }) => outcome === "ended")
    .map(({ pid }) => pid)
    .sort();

/** Apple's program for a virtual machine, which Docker Desktop's, Colima's and tart's run as; qemu on Linux. */
const MACHINE =
  process.platform === "darwin" ? "com.apple.Virtualization.VirtualMachine" : "qemu-system-x86_64";

/** A machine's life as the stand-ins live it: named as the machine, its disk open for writing, the folder's file read, then ready. */
const MACHINE_PROGRAM = `const fs = require("node:fs"); process.title = process.argv[1]; fs.openSync(process.argv[2], "a+"); fs.openSync(process.argv[3], "r"); fs.writeFileSync(process.argv[4], ""); setTimeout(() => {}, 300_000);`;

/**
 * Stand-in machines around one task, holding files as a real one does: its
 * disk open for writing, and a file of the task's folder a container mounts.
 * Each is a copy of Node under the machine's name, since a Mac refuses to run
 * a copy of its own programs and names a linked one by its target. Setting
 * the title names it on Linux, where Node renames its main thread.
 */
class MachineWorld {
  private readonly pids: number[] = [];
  private readonly outside: string;

  constructor(
    private readonly folder: string,
    root: string,
  ) {
    this.outside = join(root, "outside");
    mkdirSync(this.outside);
    writeFileSync(join(folder, "mounted.txt"), "a file a container reads");
    copyFileSync(process.execPath, join(this.outside, MACHINE), constants.COPYFILE_FICLONE);
    chmodSync(join(this.outside, MACHINE), 0o755);
  }

  async start() {
    // Keeps its disk in the folder, so only its age keeps it.
    const older = await this.machine("older", this.folder);
    // Birth stamps count whole seconds: the task starts two seconds later.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const startedAt = Date.now();
    const shared = await this.machine("shared", this.outside);
    const own = await this.machine("own", this.folder);
    const ordinary = await detached(
      `exec sleep 306 3<"${join(this.folder, "mounted.txt")}"`,
      this.outside,
      join(this.outside, "ordinary.pid"),
    );
    this.pids.push(ordinary);
    return { startedAt, stay: { older, shared }, end: { own, ordinary } };
  }

  /**
   * Starts a machine other work may share, the task's own machine and an
   * ordinary program reading the folder from one command that leads a process
   * group of its own, as Claude's client starts each command's shell, and as
   * `podman machine start` leaves its machine in that group on a Mac. The
   * command waits two seconds, in which the app claims its group for
   * `taskId`, then ends while the three run on in it.
   */
  async fromCommand(groups: ShellGroups, taskId: string) {
    const mounted = join(this.folder, "mounted.txt");
    const start = (name: string, diskFolder: string) =>
      `"$1" -e "$2" "$3" "${join(diskFolder, `${name}.img`)}" "${mounted}" "${join(this.outside, `${name}.ready`)}" </dev/null >/dev/null 2>&1 & echo $! > "${join(this.outside, `${name}.pid`)}"`;
    const script = [
      start("shared", this.outside),
      start("own", this.folder),
      `sleep 307 3<"${mounted}" </dev/null >/dev/null 2>&1 & echo $! > "${join(this.outside, "ordinary.pid")}"`,
      "sleep 2",
    ].join("\n");
    const command = spawn(
      "/bin/sh",
      ["-c", script, "sh", join(this.outside, MACHINE), MACHINE_PROGRAM, MACHINE],
      { cwd: this.outside, detached: true, stdio: "ignore" },
    );
    const exited = once(command, "exit");
    expect(await claimShellGroup(groups, taskId, pidOf(command))).toBe(true);
    await exited;
    const [shared, own, ordinary] = ["shared", "own", "ordinary"].map((name) =>
      Number(readFileSync(join(this.outside, `${name}.pid`), "utf8").trim()),
    ) as [number, number, number];
    this.pids.push(shared, own, ordinary);
    await vi.waitFor(() => {
      expect(existsSync(join(this.outside, "shared.ready"))).toBe(true);
      expect(existsSync(join(this.outside, "own.ready"))).toBe(true);
    }, WAIT);
    expect(await leftIn(pidOf(command))).toEqual(expect.arrayContaining([shared, own, ordinary]));
    return { stay: { shared }, end: { own, ordinary } };
  }

  end(): void {
    killAll(this.pids);
  }

  private async machine(name: string, diskFolder: string): Promise<number> {
    const ready = join(this.outside, `${name}.ready`);
    const pidFile = join(this.outside, `${name}.pid`);
    const start = `(exec "$1" -e "$2" "$3" "$4" "$5" "$6" </dev/null >/dev/null 2>&1 & echo $! > "$7")`;
    await exec(
      "/bin/sh",
      [
        "-c",
        start,
        "sh",
        join(this.outside, MACHINE),
        MACHINE_PROGRAM,
        MACHINE,
        join(diskFolder, `${name}.img`),
        join(this.folder, "mounted.txt"),
        ready,
        pidFile,
      ],
      { cwd: this.outside, timeout: 2_000 },
    );
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    this.pids.push(pid);
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), WAIT);
    return pid;
  }
}

/**
 * INF-18976's goal: "Close runs the task's stops inside, then destroys only
 * its own container", and its review: a stop written for the inside, such as
 * `rm -rf /var/lib/app`, must never run on the computer.
 */
describe("the leftovers of a task whose commands ran in a container", () => {
  /** A task whose stops say in one file where each ran, in the order they did. */
  function contained() {
    const root = scratchDir("infinitary-leftover-contained-");
    const crewmatesDir = join(root, "crewmates");
    const taskFolder = join(crewmatesDir, "task-first");
    const log = join(root, "ran.log");
    const enter = join(root, "enter");
    writeFileSync(enter, '#!/bin/sh\nPLACE=inside exec /bin/sh "$@"\n', { mode: 0o755 });
    const add = (name: string, inside: boolean, folder = taskFolder) =>
      taskStopsCommand(folder, Date.now, undefined, undefined, inside).add({
        label: name,
        command: `echo "${name} \${PLACE:-on the computer}" >>'${log}'`,
      });
    const environment = (close = async () => {}) => ({
      name: "Docker",
      enter,
      close: async () => {
        await close();
        appendFileSync(log, "destroyed\n");
      },
    });
    const ran = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
    return { root, crewmatesDir, taskFolder, add, environment, ran };
  }

  it("runs its own stops inside, then destroys the container, then runs the computer's own", async () => {
    const { taskFolder, add, environment, ran } = contained();
    add("machine", false);
    add("database", true);
    add("server", true);
    const report = await sweepLeftovers({ taskFolder, folders: [], environment: environment() });
    expect(ran()).toEqual([
      "server inside",
      "database inside",
      "destroyed",
      "machine on the computer",
    ]);
    expect(report.stops).toEqual([
      { label: "server", outcome: "ran" },
      { label: "database", outcome: "ran" },
      { label: "machine", outcome: "ran" },
    ]);
  });

  it("names a container it could not destroy, and still finishes the close", async () => {
    const { taskFolder, add, environment, ran } = contained();
    add("machine", false);
    const report = await sweepLeftovers({
      taskFolder,
      folders: [],
      environment: environment(() => Promise.reject(new Error("no engine"))),
    });
    expect(ran()).toEqual(["machine on the computer"]);
    expect(report.stops).toEqual([
      { label: "Docker", outcome: "failed" },
      { label: "machine", outcome: "ran" },
    ]);
  });

  it("runs an inside stop nowhere once its container, or the way into it, is gone", async () => {
    for (const gone of ["container", "way in"] as const) {
      const { taskFolder, add, environment, ran } = contained();
      add("server", true);
      const { enter: _enter, ...noWayIn } = environment();
      const report = await sweepLeftovers({
        taskFolder,
        folders: [],
        ...(gone === "way in" ? { environment: noWayIn } : {}),
      });
      expect(report.stops, gone).toEqual([{ label: "server", outcome: "failed" }]);
      expect(ran(), gone).toEqual(gone === "way in" ? ["destroyed"] : []);
      expect(report.keptInFile, gone).toBeUndefined();
      expect(readStops(taskFolder).stops, gone).toEqual([]);
    }
  });

  it("hands the task that carries its work on only the stops of the computer", async () => {
    const { crewmatesDir, taskFolder, add, environment, ran } = contained();
    add("machine", false);
    add("server", true);
    const next = join(crewmatesDir, "task-next");
    const report = await sweepLeftovers({
      taskFolder,
      folders: [],
      environment: environment(),
      handTo: { folder: next, key: "INF-2" },
    });
    expect(ran()).toEqual(["server inside", "destroyed"]);
    expect(report).toMatchObject({ handed: 1, handedTo: "INF-2" });
    // The next task has a container of its own, which a handed stop never enters.
    add("page", true, next);
    await sweepLeftovers({ taskFolder: next, folders: [], environment: environment() });
    expect(ran().slice(2)).toEqual(["page inside", "destroyed", "machine on the computer"]);
  });

  it("ends the container of an open task that left this computer, and keeps the computer's stops for its close", async () => {
    const { crewmatesDir, taskFolder, add, environment, ran } = contained();
    add("machine", false);
    add("server", true);
    let close = (): Promise<void> => Promise.reject(new Error("no engine"));
    const notes: string[] = [];
    const sweeps = new LeftoverPrograms({
      crewmatesDir,
      environments: { closing: async () => environment(() => close()) },
      tasks: {
        get: () => undefined,
        note: (_id, line) => notes.push(words(line)),
        graph: { carrierOf: () => undefined, escalatedTo: () => [] },
      },
    });
    await expect(sweeps.leave("task-first")).rejects.toThrow("no engine");
    expect(notes).toEqual(['Leftovers at close: stop "server" ran.']);
    close = async () => {};
    expect(await sweeps.leave("task-first")).toEqual({
      stops: [],
      programs: [],
      holders: "checked",
    });
    expect(ran()).toEqual(["server inside", "destroyed"]);
    expect(readStops(taskFolder).stops.map((stop) => stop.label)).toEqual(["machine"]);
  });
});

describe("what a close leaves, and a look clearing it", () => {
  /**
   * INF-2574's approved plan under direction C, piece 2, done criterion 7:
   * a scratch task's close on a computer that runs work leaves a stop that
   * failed and a program that survived, with a finished task's run in the
   * line; the computer lists all three, and the app's rerun and end clear
   * the stop and the program, checking the program's start time first.
   */
  it("keeps a failed stop and a survivor, lists them, and clears them through the app", async () => {
    const root = scratchDir("infinitary-left-behind-");
    const tasks = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
    const folders = tasks.ensure("task-closed");
    tasks.writeState("task-closed", { ...tasks.state("task-closed"), closed: true });
    const elsewhere = scratchDir("infinitary-left-behind-elsewhere-");
    const pids: number[] = [];
    try {
      // A machine its stop ends only once the machine is ready: at the close it is not, so the stop fails.
      const machine = await detached("exec sleep 302", elsewhere, join(elsewhere, "vm.pid"));
      pids.push(machine);
      taskStopsCommand(folders.root, Date.now).add({
        label: "scratch machine",
        command: `test -f ready && kill "$(cat vm.pid)"`,
        cwd: elsewhere,
      });
      // A program holding its temporary folder, which the close ends.
      mkdirSync(folders.temp, { recursive: true });
      const holder = await detached(
        `exec sleep 303 3>>"${join(folders.temp, "machine.log")}"`,
        folders.temp,
        join(elsewhere, "holder.pid"),
      );
      pids.push(holder);

      const report = await placedLeftovers(tasks, { graceMs: 2000 })("task-closed", {});
      expect(report.stops).toEqual([{ label: "scratch machine", outcome: "failed", exitCode: 1 }]);
      expect(report.programs).toEqual([
        { pid: holder, name: "sleep", outcome: "ended", started: expect.any(String) },
      ]);
      expect(await running(machine)).toBe(true);

      // A test cannot make a program outlive a kill, so the close's record of
      // one that did stands in: a real program with its real start time, and
      // one whose number the record names with another program's start time.
      const survivor = await detached("exec sleep 304", elsewhere, join(elsewhere, "s.pid"));
      const reused = await detached("exec sleep 305", elsewhere, join(elsewhere, "r.pid"));
      pids.push(survivor, reused);
      const started = (await readProcesses())?.find((row) => row.pid === survivor)?.started;
      expect(started).toBeDefined();
      keepLeftovers(
        folders.root,
        [],
        [
          { pid: survivor, name: "sleep", outcome: "survived", started: started ?? "" },
          { pid: reused, name: "sleep", outcome: "survived", started: "Thu Jan  1 00:00:00 1970" },
        ],
      );
      const booked = {
        id: "6f1c2b7e-1f0a-4c55-9d3e-2b8a4f6c9e10",
        taskId: "task-closed",
        demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
        state: "running" as const,
        ahead: 0,
      };
      const here = leftBehindHere({
        tasksDir: tasks.tasksDir,
        closed: (task) => tasks.has(task) && tasks.state(task).closed,
        runs: () => [booked],
        graceMs: 2000,
      });

      expect(await here.list()).toEqual({
        stops: [
          {
            task: "task-closed",
            id: "s1",
            label: "scratch machine",
            outcome: "failed",
            exitCode: 1,
          },
        ],
        programs: [{ task: "task-closed", pid: survivor, name: "sleep", started }],
        runs: [{ task: "task-closed", id: booked.id, state: "running", demand: booked.demand }],
        kept: ["task-closed"],
      });

      // The captain picked all three: the machine is ready now, so its stop runs.
      writeFileSync(join(elsewhere, "ready"), "");
      expect(await here.rerun("task-closed", "s1")).toEqual({
        label: "scratch machine",
        outcome: "ran",
      });
      await vi.waitFor(async () => expect(await running(machine)).toBe(false), WAIT);
      // The independent review of this change found `end` signalled a kept
      // number when the process table could not be read: it must refuse.
      const blind = leftBehindHere({
        tasksDir: tasks.tasksDir,
        closed: (task) => task === "task-closed",
        runs: () => [],
        processes: async () => null,
        graceMs: 2000,
      });
      expect(await blind.end("task-closed", survivor)).toMatchObject({ refused: "refused" });
      expect(await running(survivor)).toBe(true);
      expect(await here.end("task-closed", survivor)).toMatchObject({ outcome: "ended" });
      await vi.waitFor(async () => expect(await running(survivor)).toBe(false), WAIT);
      // A number whose program is not the one the close kept is never signalled.
      expect(await here.end("task-closed", reused)).toMatchObject({ outcome: "gone" });
      expect(await running(reused)).toBe(true);

      expect(await here.list()).toEqual({
        stops: [],
        programs: [],
        runs: [{ task: "task-closed", id: booked.id, state: "running", demand: booked.demand }],
        kept: [],
      });
      expect(existsSync(join(folders.root, KEPT_LEFTOVERS_FILE))).toBe(false);
      expect(readdirSync(join(tasks.tasksDir, KEPT_INDEX_DIR))).toEqual([]);
    } finally {
      killAll(pids);
    }
  });
});

describe("a job the captain asked to keep", () => {
  /**
   * INF-4381's approved plan, piece 1, done criteria 3 and 9: a merged
   * close leaves the job a keep recorded running, with the program working
   * in its kept folder, while the program holding the task's temporary
   * folder ends; the home records the job and the line names it.
   */
  it("keeps the program in its kept folder past a merged close, and ends the other", async () => {
    const root = scratchDir("infinitary-kept-merged-");
    const crewmatesDir = join(root, "crewmates");
    const taskFolder = join(crewmatesDir, "task-merged");
    const temp = join(taskFolder, TEMP_DIR_NAME);
    mkdirSync(temp, { recursive: true });
    const pids: number[] = [];
    try {
      const keep = taskStopsCommand(taskFolder, Date.now).keep({
        label: "nightly photo backup",
        check: "true",
        remove: "false",
      }).kept;
      const folder = keep?.folder ?? "";
      expect(existsSync(folder)).toBe(true);
      // The job's run, working in its kept folder with its log open there.
      const job = await detached(
        `exec sleep 310 3>>"${join(folder, "backup.log")}"`,
        folder,
        join(root, "job.pid"),
      );
      pids.push(job);
      // Scaffolding left holding the temporary folder.
      const scaffold = await detached(
        `exec sleep 311 3>>"${join(temp, "scratch.log")}"`,
        temp,
        join(root, "scaffold.pid"),
      );
      pids.push(scaffold);
      const records = new Map<string, TaskRecord>([
        [
          "task-merged",
          {
            id: "task-merged",
            key: "INF-11",
            status: "done",
            closedReason: "merged",
            startedAt: Date.now() - 60_000,
            worktreeDir: "",
            workspaceState: "removed",
            deviceId: null,
          } as unknown as TaskRecord,
        ],
      ]);
      const notes: { text: string; data?: Record<string, unknown> }[] = [];
      const sweeps = new LeftoverPrograms({
        crewmatesDir,
        graceMs: 2000,
        tasks: {
          get: (id) => records.get(id),
          note: (_id, text, options) =>
            notes.push({ text: words(text), ...(options.data ? { data: options.data } : {}) }),
          graph: { carrierOf: (id) => records.get(id), escalatedTo: () => [] },
        },
      });
      await sweeps.begin("task-merged");

      // The report carries the keep as recorded, without when or where it was recorded.
      const { at: _at, ...kept } = keep ?? { at: 0 };
      expect(leftoversOf(notes[0]?.data)).toEqual({
        stops: [],
        programs: [{ pid: scaffold, name: "sleep", outcome: "ended", started: expect.any(String) }],
        holders: "checked",
        kept: [kept],
      });
      expect(notes[0]?.text).toBe(
        `Leftovers at close: job "nightly photo backup" keeps running; sleep (${scaffold}) ended.`,
      );
      await vi.waitFor(async () => expect(await running(scaffold)).toBe(false), WAIT);
      expect(await running(job)).toBe(true);
      expect(existsSync(folder)).toBe(true);
      expect(sweeps.keptJobs.list()).toEqual([
        expect.objectContaining({
          computer: null,
          label: "nightly photo backup",
          folder,
          task: "task-merged",
          key: "INF-11",
        }),
      ]);
      expect(readStops(taskFolder).keeps).toBeUndefined();
    } finally {
      killAll(pids);
    }
  });

  /**
   * The plan's criteria 4 and 6, by the captain's answer that a discarded
   * task's job is removed: each keep's remove runs once, after the stops,
   * as a stop does; a failed remove is kept as a stop is; and on a computer
   * that runs work a close order with no word on keeps removes them too,
   * while one that says keep answers the job in its report. A folder the
   * job left read-only in its kept folder is still removed, never stopping
   * the close (the review of INF-4387).
   */
  it("removes a kept job at a discard, after the stops, and keeps a failed remove", async () => {
    const root = scratchDir("infinitary-kept-discarded-");
    const crewmatesDir = join(root, "crewmates");
    const taskFolder = join(crewmatesDir, "task-discarded");
    mkdirSync(join(taskFolder, TEMP_DIR_NAME), { recursive: true });
    const order = join(root, "order.log");
    const pids: number[] = [];
    try {
      const command = taskStopsCommand(taskFolder, Date.now);
      const removed = command.keep({
        label: "nightly photo backup",
        check: "true",
        remove: `kill "$(cat '${join(root, "job.pid")}')" && echo remove >> '${order}'`,
      }).kept;
      const failing = command.keep({ label: "hourly sync", check: "true", remove: "exit 3" }).kept;
      command.add({ label: "scratch machine", command: `echo stop >> '${order}'` });
      const job = await detached("exec sleep 312", removed?.folder ?? "", join(root, "job.pid"));
      pids.push(job);
      // A cache the job made and left read-only, as some tools leave theirs.
      const cache = join(removed?.folder ?? "", "cache");
      mkdirSync(cache);
      writeFileSync(join(cache, "photos.idx"), "index\n");
      chmodSync(cache, 0o500);
      const records = new Map<string, TaskRecord>([
        [
          "task-discarded",
          {
            id: "task-discarded",
            key: "INF-12",
            status: "dropped",
            closedReason: "discarded",
            startedAt: Date.now() - 60_000,
            worktreeDir: "",
            workspaceState: "removed",
            deviceId: null,
          } as unknown as TaskRecord,
        ],
      ]);
      const notes: { text: string; data?: Record<string, unknown> }[] = [];
      const sweeps = new LeftoverPrograms({
        crewmatesDir,
        graceMs: 2000,
        tasks: {
          get: (id) => records.get(id),
          note: (_id, text, options) =>
            notes.push({ text: words(text), ...(options.data ? { data: options.data } : {}) }),
          graph: { carrierOf: (id) => records.get(id), escalatedTo: () => [] },
        },
      });
      await sweeps.begin("task-discarded");

      expect(leftoversOf(notes[0]?.data)).toEqual({
        stops: [{ label: "scratch machine", outcome: "ran" }],
        programs: [],
        holders: "checked",
        removed: [
          { label: "hourly sync", outcome: "failed", exitCode: 3 },
          { label: "nightly photo backup", outcome: "ran" },
        ],
        keptInFile: true,
      });
      expect(notes[0]?.text).toBe(
        'Leftovers at close: stop "scratch machine" ran; job "hourly sync" could not be removed (exit 3); job "nightly photo backup" was removed.',
      );
      expect(readFileSync(order, "utf8").trim().split("\n")).toEqual(["stop", "remove"]);
      await vi.waitFor(async () => expect(await running(job)).toBe(false), WAIT);
      expect(existsSync(removed?.folder ?? "")).toBe(false);
      expect(existsSync(failing?.folder ?? "")).toBe(true);
      const left = JSON.parse(readFileSync(join(taskFolder, KEPT_LEFTOVERS_FILE), "utf8"));
      expect(left.stops).toEqual([
        expect.objectContaining({
          id: failing?.id,
          label: "hourly sync",
          command: "exit 3",
          cwd: failing?.folder,
        }),
      ]);
      expect(sweeps.keptJobs.list()).toEqual([]);

      // On a computer that runs work.
      const tasks = new PlacedTasks(join(root, "work"), join(root, "worktrees"));
      const there = tasks.ensure("task-there");
      tasks.writeState("task-there", { ...tasks.state("task-there"), closed: true });
      const BACKUP = { label: "nightly photo backup", check: "true", remove: "true" };
      const keptThere = taskStopsCommand(there.root, Date.now).keep(BACKUP).kept;
      expect(keptThere?.folder.startsWith(join(root, "work", "kept"))).toBe(true);
      const kept = await placedLeftovers(tasks)("task-there", { keeps: "keep" });
      expect(kept.kept).toEqual([expect.objectContaining({ ...BACKUP, id: keptThere?.id })]);
      taskStopsCommand(there.root, Date.now).keep(BACKUP);
      const unsaid = await placedLeftovers(tasks)("task-there", {});
      expect(unsaid.removed).toEqual([{ label: BACKUP.label, outcome: "ran" }]);
    } finally {
      killAll(pids);
    }
  });

  /**
   * INF-15306, found by INF-15290: a discard runs a keep's remove in the
   * job's kept folder, as Kept running's Remove runs a kept job's, here and
   * on a computer that runs work. So a remove written with a relative path
   * does the same either way, and never reaches the working copy the
   * crewmate's shell recorded the keep from.
   */
  it("runs a relative remove in the kept folder at a discard, as Kept running's Remove does", async () => {
    const root = realpathSync(scratchDir("infinitary-kept-folder-"));
    const where = join(root, "where.log");
    const copies: string[] = [];
    /** A nightly backup kept from a shell in the task's working copy, which holds a file of the same name. */
    const keepFrom = (taskFolder: string, copy: string, task: string) => {
      mkdirSync(copy, { recursive: true });
      writeFileSync(join(copy, "backup.timer"), "the project's own file\n");
      copies.push(copy);
      const kept = taskStopsCommand(taskFolder, Date.now).keep({
        label: "nightly photo backup",
        check: "test -f backup.timer",
        remove: `echo "${task} $(pwd -P)" >> '${where}' && rm backup.timer`,
        cwd: copy,
      }).kept;
      writeFileSync(join(kept?.folder ?? "", "backup.timer"), "[Timer]\nOnCalendar=daily\n");
    };

    // Here: one task discarded, one merged and its job then removed under Kept running.
    const crewmatesDir = join(root, "crewmates");
    const records = new Map<string, TaskRecord>();
    for (const [id, status, closedReason] of [
      ["task-discarded", "dropped", "discarded"],
      ["task-merged", "done", "merged"],
    ] as const) {
      keepFrom(join(crewmatesDir, id), join(root, "worktrees", id), id);
      records.set(id, {
        id,
        key: id,
        status,
        closedReason,
        startedAt: Date.now() - 60_000,
        worktreeDir: "",
        workspaceState: "removed",
        deviceId: null,
      } as unknown as TaskRecord);
    }
    const notes: string[] = [];
    const sweeps = new LeftoverPrograms({
      crewmatesDir,
      tasks: {
        get: (id) => records.get(id),
        note: (_id, text) => notes.push(words(text)),
        graph: { carrierOf: () => undefined, escalatedTo: () => [] },
      },
    });
    await sweeps.begin("task-discarded");
    await sweeps.begin("task-merged");
    const running = new KeptRunning({
      jobs: sweeps.keptJobs,
      work: {
        ask: () => Promise.reject(new Error("no computer that runs work here")),
        inReach: () => false,
        takesCurrentWork: () => false,
        version: () => undefined,
      },
      computerName: () => undefined,
      homeName: () => "MacBook Pro",
    });
    expect(await running.remove("task-merged-s1")).toEqual({ id: "task-merged-s1", removed: true });

    // On a computer that runs work: its close order's sweep, and its answer to Kept running's order.
    const tasks = new PlacedTasks(join(root, "work"), join(root, "worktrees-there"));
    for (const id of ["task-there", "task-kept-there"]) {
      const there = tasks.ensure(id);
      tasks.writeState(id, { ...tasks.state(id), closed: true });
      keepFrom(there.root, there.work, id);
    }
    const discarded = await placedLeftovers(tasks)("task-there", {});
    const merged = await placedLeftovers(tasks)("task-kept-there", { keeps: "keep" });
    const job = merged.kept?.[0];
    expect(
      await runKeptJobHere(
        [join(root, "work", "kept")],
        [{ action: "remove", label: job?.label, command: job?.remove, folder: job?.folder }],
      ),
    ).toEqual({ outcome: "ran" });

    expect(readFileSync(where, "utf8").trim().split("\n")).toEqual([
      `task-discarded ${join(root, "kept", "task-discarded-s1")}`,
      `task-merged ${join(root, "kept", "task-merged-s1")}`,
      `task-there ${join(root, "work", "kept", "task-there-s1")}`,
      `task-kept-there ${join(root, "work", "kept", "task-kept-there-s1")}`,
    ]);
    expect(notes[0]).toBe('Leftovers at close: job "nightly photo backup" was removed.');
    expect(discarded.removed).toEqual([{ label: "nightly photo backup", outcome: "ran" }]);
    expect(copies.filter((copy) => !existsSync(join(copy, "backup.timer")))).toEqual([]);
  });

  /**
   * docs/leftover-programs.md, "A first mate's move": the move's stop waits
   * for the closes' sweeps already begun, so the job a merged close keeps is
   * recorded before the stop names this computer's jobs under its new entry.
   */
  it("answers every begun sweep settled only once the job it kept is recorded", async () => {
    const root = scratchDir("infinitary-kept-settled-");
    const crewmatesDir = join(root, "crewmates");
    taskStopsCommand(join(crewmatesDir, "task-merged"), Date.now).keep({
      label: "nightly photo backup",
      check: "true",
      remove: "false",
    });
    const record = {
      id: "task-merged",
      key: "INF-11",
      status: "done",
      closedReason: "merged",
      startedAt: Date.now() - 60_000,
      worktreeDir: "",
      workspaceState: "removed",
      deviceId: null,
    } as unknown as TaskRecord;
    const sweeps = new LeftoverPrograms({
      crewmatesDir,
      graceMs: 2000,
      tasks: {
        get: (id) => (id === record.id ? record : undefined),
        note: () => {},
        graph: { carrierOf: () => undefined, escalatedTo: () => [] },
      },
    });
    let crewmateStopped = () => {};
    void sweeps.begin(
      "task-merged",
      new Promise<void>((resolve) => {
        crewmateStopped = resolve;
      }),
    );
    let settled = false;
    const all = sweeps.allSettled().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(settled).toBe(false);
    crewmateStopped();
    await all;
    expect(sweeps.keptJobs.list()).toEqual([
      expect.objectContaining({
        computer: null,
        label: "nightly photo backup",
        task: "task-merged",
      }),
    ]);
  });
});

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
