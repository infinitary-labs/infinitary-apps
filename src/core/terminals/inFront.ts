import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import type { PtyProcess } from "./pty";

const run = promisify(execFile);

/** A program's name as a person knows it: no folder, no login mark, no extension. */
export function shellName(program: string): string {
  return basename(program.replaceAll("\\", "/"))
    .replace(/^-/, "")
    .replace(/\.exe$/i, "");
}

/** The command in front of `shell`, empty at its prompt, or undefined where the system does not say. */
export function runningIn(process: PtyProcess, shell: string): string | undefined {
  if (hostPlatform() === "win32" || !process.process) return undefined;
  const name = shellName(process.process.split(" ")[0] ?? "");
  return name === shell || name === "spawn-helper" ? "" : name;
}

/** Asks the system which job the terminal is given to, since a script can run under the shell's own name. */
export async function inFrontOf(process: PtyProcess, shell: string): Promise<string | null> {
  const name = runningIn(process, shell);
  if (name === undefined || process.pid === undefined) return null;
  if (name) return name;
  try {
    const { stdout } = await run("ps", ["-o", "tpgid=", "-p", String(process.pid)], {
      env: hostEnv(),
    });
    return Number(stdout.trim()) === process.pid ? "" : shell;
  } catch {
    return null;
  }
}
