import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { hostEnv } from "../../src/core/hostEnv";
import { writeNodeStandIn } from "./nodeStandIn";
import { scratchDir } from "./scratchDirs";

/**
 * The PATH for a run of the Linux package-check command: the Bash stand-ins in
 * `standIns` first, if any, and a stand-in `timeout` when macOS has no GNU one.
 *
 * macOS checks a newly written program when it first runs, which was measured to
 * take up to 2.4 seconds, so a half-second limit could end a stand-in before its
 * first line. Each stand-in therefore runs once here, before any limit counts.
 */
export function packageTimeoutPath(standIns?: string): string {
  const path = [standIns, hostEnv().PATH].filter(Boolean).join(delimiter);
  if (process.platform !== "darwin") return path;
  if (standIns) {
    // Bash reads BASH_ENV before a script's first line, so none of its lines run.
    const stop = join(scratchDir("inf-package-stand-in-"), "stop");
    writeFileSync(stop, "exit 0\n");
    for (const name of readdirSync(standIns))
      spawnSync(join(standIns, name), { env: { ...hostEnv(), BASH_ENV: stop } });
  }
  const installed = spawnSync("timeout", ["--version"], { encoding: "utf8", env: hostEnv() });
  if (installed.status === 0 && installed.stdout.includes("GNU coreutils")) return path;
  const bin = join(scratchDir("inf-package-timeout-"), "bin");
  mkdirSync(bin);
  writeNodeStandIn(
    join(bin, "timeout"),
    `const { spawn } = require("node:child_process");
const [killAfter, duration, command, ...args] = process.argv.slice(2);
const seconds = (value) => /^\\d+(?:\\.\\d+)?s$/.test(value) ? Number(value.slice(0, -1)) : NaN;
const limit = seconds(duration);
const grace = seconds(killAfter?.replace(/^--kill-after=/, ""));
if (!command || !Number.isFinite(limit) || !Number.isFinite(grace)) process.exit(125);
const child = spawn(command, args, { stdio: "inherit", detached: true });
let expired = false;
let spawnFailure;
let killTimer;
const signal = (name) => { try { process.kill(-child.pid, name); } catch (error) { if (error.code !== "ESRCH") throw error; } };
const timer = setTimeout(() => {
  expired = true;
  signal("SIGTERM");
  killTimer = setTimeout(() => signal("SIGKILL"), grace * 1000);
}, limit * 1000);
child.on("error", (error) => { clearTimeout(timer); spawnFailure = error.code === "ENOENT" ? 127 : 126; });
child.on("close", (code, endedBy) => {
  clearTimeout(timer);
  clearTimeout(killTimer);
  process.exitCode = expired ? 124 : spawnFailure ?? code ?? (128 + (require("node:os").constants.signals[endedBy] || 0));
});
`,
  );
  // Without a command it only answers 125.
  spawnSync(join(bin, "timeout"), { env: hostEnv() });
  return [standIns, bin, hostEnv().PATH].filter(Boolean).join(delimiter);
}
