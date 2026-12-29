import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, vi } from "vitest";
import { claimShellGroup, type ShellGroups } from "../../src/core/placed/shellGroups";
import { leftIn, pidOf } from "./finishedCommands";

/**
 * Real programs standing in for what a task's close and let-go find left
 * running (src/core/tasks/leftoverPrograms.ts): ones the system adopted, and
 * copies of Node standing in for virtual machines.
 */

const exec = promisify(execFile);

/**
 * Each wait names its own window, and every read in it is asynchronous with
 * a time limit of its own: a poll that blocked the test's thread once let a
 * wait that could not pass run to the load clock's wall cap instead of
 * failing at its window with what it saw.
 */
export const WAIT = { timeout: 5_000, interval: 100 };
const READ = { encoding: "utf8" as const, timeout: 2_000 };

async function stateOf(pid: number): Promise<string> {
  try {
    return (await exec("/bin/ps", ["-o", "stat=", "-p", String(pid)], READ)).stdout.trim();
  } catch {
    return "";
  }
}

/** Whether a program with this number is still running (a zombie counts as gone). */
export async function running(pid: number): Promise<boolean> {
  const state = await stateOf(pid);
  return state !== "" && !state.startsWith("Z");
}

/**
 * Starts a program the system adopts, as `qemu -daemonize` or a backgrounded
 * `tart run` is: the shell that starts it exits at once, so ending the
 * crewmate's session and its shell commands never reaches it. `ownGroup`
 * gives it a process group of its own, as a heavy run's is.
 */
export async function detached(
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

export function killAll(pids: readonly number[]): void {
  for (const pid of pids)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone, as the close left it.
    }
}

/** Those of the programs still running, by the name the test gave them. */
export async function alive(pids: Record<string, number>): Promise<Record<string, number>> {
  const still: Record<string, number> = {};
  for (const [name, pid] of Object.entries(pids)) if (await running(pid)) still[name] = pid;
  return still;
}

export const endedPids = (programs: readonly { pid: number; outcome: string }[] = []): number[] =>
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
export class MachineWorld {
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
