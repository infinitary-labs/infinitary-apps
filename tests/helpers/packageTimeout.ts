import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { hostEnv } from "../../src/core/hostEnv";
import { writeNodeStandIn } from "./nodeStandIn";
import { scratchDir } from "./scratchDirs";

/** A watchdog for the Linux package-check command when macOS has no GNU timeout. */
export function packageTimeoutPath(): string {
  const path = hostEnv().PATH ?? "";
  if (process.platform !== "darwin") return path;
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
  return `${bin}${delimiter}${path}`;
}
