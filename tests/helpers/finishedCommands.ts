import { type ChildProcess, spawn } from "node:child_process";
import { readProcesses } from "../../src/core/placed/processResources";

/**
 * A crewmate's finished command of the shape that once left 40 programs
 * running on a computer that runs work: `read -t` times out, its shell ends,
 * and the program its process substitution started keeps running in the
 * shell's process group, adopted by the system. The shell leads a group of
 * its own, as Claude's client starts each command's shell.
 */
export function commandShell(cwd: string): ChildProcess {
  return spawn("bash", ["-c", "read -t 2 < <(exec sleep 600)"], {
    cwd,
    detached: true,
    stdio: "ignore",
  });
}

export function pidOf(child: ChildProcess): number {
  if (!child.pid) throw new Error("the shell did not start");
  return child.pid;
}

/** The programs still running in the group the shell `group` led. */
export async function leftIn(group: number): Promise<number[]> {
  const rows = await readProcesses();
  if (!rows) throw new Error("the process table did not read");
  return rows.filter((row) => row.group === group && !row.exited).map((row) => row.pid);
}

/** The one program the ended shell `group` left running. */
export async function leftBy(group: number): Promise<number> {
  const left = await leftIn(group);
  const [pid] = left;
  if (pid === undefined || left.length > 1)
    throw new Error(`group ${group} holds ${left.length} programs, not the one its shell left`);
  return pid;
}

export function killIfRunning(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
