import { spawn } from "node:child_process";
import { join } from "node:path";
import { hostEnv } from "../hostEnv";
import { windowsJobs } from "../placed/windowsProcesses";

/**
 * Kill a detached shell and every program in its group, or on Windows its
 * tree, for a shell that leads no Windows job; `killGroup` ends one that
 * does. Both stand apart from `jobManager.ts` so that running one saved
 * command loads none of the jobs.
 */
export function killTree(
  job: { child: ReturnType<typeof spawn>; windows: boolean },
  signal: NodeJS.Signals,
): void {
  const pid = job.child.pid;
  if (!pid) return;
  if (job.windows) {
    // taskkill names the tree by its root's number, which Windows may give
    // another program once the shell has exited.
    if (job.child.exitCode !== null || job.child.signalCode !== null) return;
    // Windows' own taskkill ends the job and every program under it, by
    // force, as Pi's bash does; nothing there takes a gentler signal.
    const root = process.env.SystemRoot ?? "C:\\Windows";
    const kill = spawn(join(root, "System32", "taskkill.exe"), ["/F", "/T", "/PID", String(pid)], {
      env: hostEnv(),
      stdio: "ignore",
      windowsHide: true,
    });
    kill.once("error", () => job.child.kill(signal));
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    job.child.kill(signal);
  }
}

/**
 * Kill a detached shell and every program in its group. On Windows, the job
 * the shell leads (`led`, the shell's birth `WindowsJobs.lead` answered),
 * and with no such job, its tree.
 */
export function killGroup(
  job: { child: ReturnType<typeof spawn>; windows: boolean; led?: string },
  signal: NodeJS.Signals,
): void {
  const pid = job.child.pid;
  if (!pid) return;
  if (job.windows) {
    // Git Bash's exec ends the program that started each script or program,
    // so the programs the shell starts, a heavy run's wrapper and what it
    // runs among them, read as having no parent, and taskkill /T, which
    // walks parents, never reaches them (#2088). The shell's job holds them
    // all, whatever their parents, and the birth keeps another program that
    // took the shell's number out of it.
    if (job.led !== undefined && windowsJobs.end(pid, job.led)) return;
  }
  killTree(job, signal);
}
