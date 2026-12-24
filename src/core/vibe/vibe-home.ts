import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { hostEnv } from "../hostEnv";
import { patchConfigAutoCompactThreshold } from "./compaction";
import { readEnvVar } from "./env";

/**
 * The account's persistent Vibe home.
 *
 * Infinitary keeps one private `VIBE_HOME` per Vibe account under its vault
 * folder (`0700`, owned by the `vibe-acp` process). Infinitary never reads,
 * copies, or parses Vibe's credential files: the child writes its own auth
 * and config there, and every worker of that account runs against the same
 * directory. `stageVibeHome` keeps its upstream name but no longer stages or
 * copies anything.
 */
export interface StagedVibeHome {
  readonly path: string;
  readonly sourceHome: string;
  dispose(): void;
}

export interface StageVibeHomeOptions {
  env?: NodeJS.ProcessEnv;
  sourceHome?: string;
  shareSessions?: boolean;
  model?: string;
  autoCompactThreshold?: number;
}

export interface BuildStagedVibeEnvOptions {
  baseEnv?: NodeJS.ProcessEnv;
  stagedHome: string;
  mode: "provider" | "probe" | "delegation";
  bridge?: boolean;
  bridgeOnly?: boolean;
}

export function resolveVibeHome(env: NodeJS.ProcessEnv = {}): string {
  const configured = readEnvVar(env, "VIBE_HOME")?.trim();
  if (!configured) throw new Error("VIBE_HOME must name the account's own Vibe home.");
  if (configured === "~" || configured.startsWith("~/") || configured.startsWith("~\\")) {
    const home = readEnvVar(env, "HOME")?.trim() || hostEnv().HOME?.trim() || homedir();
    if (home) {
      return resolve(configured === "~" ? home : join(home, configured.slice(2)));
    }
  }
  return resolve(configured);
}

async function tryChmod(target: string, mode: number): Promise<void> {
  await chmod(target, mode).catch(() => undefined);
}

export async function stageVibeHome(options: StageVibeHomeOptions = {}): Promise<StagedVibeHome> {
  const sourceHome = options.sourceHome
    ? resolve(options.sourceHome)
    : resolveVibeHome(options.env ?? hostEnv());
  await mkdir(sourceHome, { recursive: true, mode: 0o700 });
  await tryChmod(sourceHome, 0o700);

  if (options.model && options.autoCompactThreshold !== undefined) {
    const configPath = join(sourceHome, "config.toml");
    const current = await readFile(configPath, "utf8").catch(() => "");
    const patched = patchConfigAutoCompactThreshold(
      current,
      options.model,
      options.autoCompactThreshold,
    );
    if (patched !== current) {
      await writeFile(configPath, patched, { encoding: "utf8", mode: 0o600 });
      await tryChmod(configPath, 0o600);
    }
  }

  return {
    path: sourceHome,
    sourceHome,
    dispose() {
      // The account's Vibe home is persistent and survives every worker.
    },
  };
}

/**
 * Build the child environment for the account's Vibe home, pinning the
 * isolation flags appropriate to the launch mode while preserving auth and
 * OS keyring access. Callers pass the host environment (`hostEnv`) as
 * `baseEnv`; this never reads `process.env` directly.
 */
export function buildStagedVibeEnv(options: BuildStagedVibeEnvOptions): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...options.baseEnv };
  for (const key of Object.keys(merged)) {
    if (key.toUpperCase() === "VIBE_HOME" && key !== "VIBE_HOME") delete merged[key];
  }

  merged.VIBE_HOME = options.stagedHome;
  merged.VIBE_ENABLE_UPDATE_CHECKS = "false";
  merged.VIBE_ENABLE_AUTO_UPDATE = "false";
  merged.VIBE_ENABLE_TELEMETRY = "false";
  merged.VIBE_SESSION_LOGGING__GENERATE_TITLES = "false";

  if (options.mode === "probe") {
    merged.VIBE_SESSION_LOGGING__ENABLED = "false";
    merged.VIBE_INCLUDE_PROJECT_CONTEXT = "false";
    merged.VIBE_ENABLE_MCP = "false";
    merged.VIBE_ENABLE_CONNECTORS = "false";
  } else if (options.mode === "provider") {
    if (options.bridge !== false) {
      merged.VIBE_INCLUDE_PROJECT_CONTEXT = "false";
      merged.VIBE_INCLUDE_COMMIT_SIGNATURE = "false";
    }
    if (options.bridgeOnly) {
      merged.VIBE_ENABLE_SUBAGENTS = "false";
      merged.VIBE_ENABLE_BACKGROUND_PROCESSES = "false";
      merged.VIBE_ENABLE_CONNECTORS = "false";
    }
  }
  return merged;
}
