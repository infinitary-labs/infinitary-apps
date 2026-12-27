import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { cutText } from "@shared/textCut";
import { hostEnv } from "../hostEnv";
import { atUtilityQos } from "../utilityQos";
import { linkOutOf, NODE_MODULES_LEADS_OUT } from "./linkOut";
import { PNPM_NOT_FOUND, type PnpmCommand, pnpmCommand } from "./pnpmCommand";

const execFileAsync = promisify(execFile);

/** A cold online install of a large monorepo fits comfortably; a hang does not. */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * How a commissioned worktree got its dependencies (interaction P0, WI-7):
 * from the shared pnpm store alone, from the network after the offline
 * attempt missed, not at all because the repo has no pnpm lockfile, or a
 * failure the crewmate can still recover from itself.
 */
export type DependencyInstall =
  | { outcome: "skipped" }
  | { outcome: "offline" | "online"; ms: number }
  | { outcome: "failed"; ms: number; error: string };

export type InstallOptions = {
  /** The pnpm executable; tests point it at a stub. */
  pnpm?: string;
  /** The search path an install finds pnpm or corepack on and runs with; the host's unless a test names one. */
  searchPath?: string;
  /** Bound on one install attempt. */
  installTimeoutMs?: number;
};

/**
 * Install a fresh worktree's dependencies before the crewmate's first turn,
 * so the worktree can build without the crewmate spending a turn on it.
 * pnpm's content-addressed store is shared across every worktree on the
 * machine, so `--offline` usually links everything with no network; only
 * when the store is missing a package does the online attempt run. The
 * lockfile is frozen either way - installing never rewrites the branch.
 * pnpm runs as the search path offers it, through corepack when only
 * that is there (`pnpmCommand`).
 * A copy whose node_modules links outside it is left alone: pnpm would
 * write and delete in that other folder, which no one asked for here.
 * Never throws: a failed install is an outcome the caller records.
 */
export async function installDependencies(
  cwd: string,
  options: InstallOptions,
): Promise<DependencyInstall> {
  if (!existsSync(join(cwd, "pnpm-lock.yaml"))) return { outcome: "skipped" };
  const started = Date.now();
  try {
    if ((await linkOutOf(cwd)) !== null)
      return { outcome: "failed", ms: Date.now() - started, error: NODE_MODULES_LEADS_OUT };
  } catch (caught) {
    return { outcome: "failed", ms: Date.now() - started, error: installError(caught) };
  }
  const env: NodeJS.ProcessEnv = {
    ...hostEnv({ CI: "true" }),
    ...(options.searchPath ? { PATH: options.searchPath } : {}),
    // Corepack 0.26 through 0.31 (Node 22.14 ships 0.31) writes
    // `packageManager` into a package.json that lacks it, an edit to the
    // task's branch; a corepack-enabled pnpm runs through corepack too.
    COREPACK_ENABLE_AUTO_PIN: "0",
  };
  const pnpm: PnpmCommand | null = options.pnpm ? [options.pnpm] : await pnpmCommand(env);
  if (!pnpm) return { outcome: "failed", ms: Date.now() - started, error: PNPM_NOT_FOUND };
  const base = ["install", "--frozen-lockfile"];
  try {
    await runInstall(options, pnpm, cwd, [...base, "--offline"], env);
    return { outcome: "offline", ms: Date.now() - started };
  } catch {
    // The shared store lacks something: fetch it.
  }
  try {
    await runInstall(options, pnpm, cwd, base, env);
    return { outcome: "online", ms: Date.now() - started };
  } catch (caught) {
    return { outcome: "failed", ms: Date.now() - started, error: installError(caught) };
  }
}

async function runInstall(
  options: InstallOptions,
  pnpm: PnpmCommand,
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const [file, ...words] = pnpm;
  // An install links thousands of files and may build native modules:
  // below the UI, with everything it starts (../utilityQos.ts).
  const command = atUtilityQos(file, [...words, ...args]);
  await execFileAsync(command.file, command.args, {
    cwd,
    timeout: options.installTimeoutMs ?? INSTALL_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
}

/** The last meaningful line of a failed install, for a timeline-sized reason. */
function installError(caught: unknown): string {
  const failure = caught as { stderr?: string; message?: string; killed?: boolean };
  if (failure.killed) return "timed out";
  const lines = `${failure.stderr ?? ""}\n${failure.message ?? ""}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const reason = lines.find((line) => /ERR_|error/i.test(line)) ?? lines.at(-1) ?? "unknown error";
  return reason.length > 200 ? `${cutText(reason, 200)}...` : reason;
}
