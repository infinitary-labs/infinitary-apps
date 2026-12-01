import { execFile } from "node:child_process";
import { hostEnv } from "./hostEnv";

/**
 * A program a person's settings name, to run for what it prints: an
 * executable's full path, then its arguments. It runs without a shell, with
 * the environment every child gets (`hostEnv`), and never longer than
 * `timeoutMs` or past `maxBytes` of output.
 */
export type HostProgram = readonly string[];

export type HostProgramLimits = { timeoutMs: number; maxBytes: number };

/**
 * What the program printed. A program that fails, is missing, runs out of
 * time or prints too much rejects with a message that says only that: the
 * error text of a failed program can carry what it printed, and what it
 * printed may be a credential.
 */
export function runHostProgram(program: HostProgram, limits: HostProgramLimits): Promise<string> {
  return new Promise((resolve, reject) => {
    const [executable, ...args] = program;
    if (!executable) {
      reject(new Error("no program"));
      return;
    }
    execFile(
      executable,
      args,
      { env: hostEnv(), timeout: limits.timeoutMs, maxBuffer: limits.maxBytes, windowsHide: true },
      (error, stdout) => {
        // i18n-exempt: an error message for a developer's log, never shown to a person.
        if (error) reject(new Error("the program failed"));
        else resolve(String(stdout));
      },
    );
  });
}
