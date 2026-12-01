import { readFileSync } from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { configureClaudeClient } from "@core/claude/claudeCli";
import { configureClaudeSetupToken } from "@core/claude/claudeSetupToken";
import { configureSettingsPath } from "@core/hostEnv";
import { configureClaudeQuotaSource } from "@core/quota/claudeQuotaSource";
import type { PoolToken } from "@core/claude/claudeTokenPool";
import type { QuotaSourceSettings } from "@core/quota/quotaSourceAdapters";

/**
 * The settings file a run names (`<app> run --settings <file>`, docs/run.md;
 * INF-1228's approved plan, piece 4): one JSON object whose `path` lists the
 * folders where programs are, in the order they are searched. With it, the
 * run asks no login shell where programs are - nobody may be logged in to
 * answer - and every child the core starts searches these folders first
 * (`configureSettingsPath`, src/core/hostEnv.ts). Whatever starts the
 * command owns the file, as it owns when and as whom the command runs.
 */

export type RunSettings = {
  path: readonly string[];
  /** The one Claude client every launch uses (`configureClaudeClient`), a full path. */
  claudeClient?: string;
  /**
   * The program that prints the Claude setup token (`configureClaudeSetupToken`):
   * a full path, then its arguments, run without a shell.
   */
  claudeSetupTokenCommand?: readonly string[];
  /**
   * Where the Claude allowance comes from in place of the usage endpoint
   * (`configureClaudeQuotaSource`): a file's full path, or a program (its
   * full path, then its arguments). At most one of the two.
   */
  claudeQuotaFile?: string;
  claudeQuotaCommand?: readonly string[];
  /**
   * Several Claude setup tokens, each a file beside its account, and the one
   * place their allowance is read from (`configureClaudeTokenPool`).
   */
  claudeTokenPool?: { tokens: readonly PoolToken[]; quota?: QuotaSourceSettings };
};

/** The settings, or why the file cannot be used, with the file's full path either way. */
export type RunSettingsReading =
  | { ok: true; file: string; settings: RunSettings }
  | { ok: false; file: string; reason: string };

/** The settings a file may hold today; any other name is a mistake, never ignored. */
const KNOWN = new Set([
  "path",
  "claudeClient",
  "claudeSetupTokenCommand",
  "claudeQuotaFile",
  "claudeQuotaCommand",
]);

/**
 * Reads the file `file` names, relative to `cwd` when it is not a full path.
 * Each reason is part of one sentence that names the file (`RUN_WORDS.settings`).
 */
export function readRunSettings(file: string, cwd: string = process.cwd()): RunSettingsReading {
  const full = resolve(cwd, file);
  const refuse = (reason: string): RunSettingsReading => ({ ok: false, file: full, reason });
  let text: string;
  try {
    text = readFileSync(full, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return refuse("there is no file there");
    if (code === "EACCES" || code === "EPERM") return refuse("this user may not read it");
    if (code === "EISDIR") return refuse("it is a folder, not a file");
    return refuse(`it could not be read (${code ?? String(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return refuse(`it is not JSON (${(error as Error).message})`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refuse(`it must hold one object, such as { "path": ["/usr/bin", "/bin"] }`);
  }
  const unknown = Object.keys(value).find((key) => !KNOWN.has(key));
  if (unknown !== undefined) {
    return refuse(`it holds a setting Infinitary does not know, "${unknown}"`);
  }
  const { path } = value as { path?: unknown };
  if (path === undefined) return refuse(`it names no "path"`);
  if (!Array.isArray(path) || path.some((entry) => typeof entry !== "string")) {
    return refuse(`"path" must be a list of folders`);
  }
  for (const entry of path as string[]) {
    if (entry.includes(delimiter)) {
      return refuse(`"${entry}" in "path" holds "${delimiter}", so it names more than one folder`);
    }
    if (!isAbsolute(entry)) {
      return refuse(`"${entry}" in "path" is not a full folder path, such as /opt/homebrew/bin`);
    }
  }
  const { claudeClient } = value as { claudeClient?: unknown };
  if (
    claudeClient !== undefined &&
    (typeof claudeClient !== "string" || !isAbsolute(claudeClient))
  ) {
    // i18n-exempt: the refusal is logged for the person who wrote the settings file, naming its keys.
    return refuse(
      `"claudeClient" must be a full path to the client, such as /Users/fm/.local/bin/claude`,
    );
  }
  const { claudeSetupTokenCommand } = value as { claudeSetupTokenCommand?: unknown };
  if (
    claudeSetupTokenCommand !== undefined &&
    !(
      Array.isArray(claudeSetupTokenCommand) &&
      claudeSetupTokenCommand.length > 0 &&
      claudeSetupTokenCommand.every((part) => typeof part === "string") &&
      isAbsolute(claudeSetupTokenCommand[0] as string)
    )
  ) {
    // i18n-exempt: the refusal is logged for the person who wrote the settings file, naming its keys.
    return refuse(
      `"claudeSetupTokenCommand" must be a list: the program's full path, then its arguments, such as ["/usr/bin/security", "find-generic-password", "-s", "claude-setup-token", "-w"]`,
    );
  }
  const { claudeQuotaFile, claudeQuotaCommand } = value as {
    claudeQuotaFile?: unknown;
    claudeQuotaCommand?: unknown;
  };
  if (
    claudeQuotaFile !== undefined &&
    (typeof claudeQuotaFile !== "string" || !isAbsolute(claudeQuotaFile))
  ) {
    // i18n-exempt: the refusal is logged for the person who wrote the settings file, naming its keys.
    return refuse(
      `"claudeQuotaFile" must be a full path to a file, such as /Users/fm/.config/claude-usage.json`,
    );
  }
  if (
    claudeQuotaCommand !== undefined &&
    !(
      Array.isArray(claudeQuotaCommand) &&
      claudeQuotaCommand.length > 0 &&
      claudeQuotaCommand.every((part) => typeof part === "string") &&
      isAbsolute(claudeQuotaCommand[0] as string)
    )
  ) {
    // i18n-exempt: the refusal is logged for the person who wrote the settings file, naming its keys.
    return refuse(
      `"claudeQuotaCommand" must be a list: the program's full path, then its arguments, such as ["/usr/local/bin/claude-usage", "--json"]`,
    );
  }
  if (claudeQuotaFile !== undefined && claudeQuotaCommand !== undefined) {
    // i18n-exempt: the refusal is logged for the person who wrote the settings file, naming its keys.
    return refuse(
      `"claudeQuotaFile" and "claudeQuotaCommand" both name the allowance's source; keep one`,
    );
  }
  return {
    ok: true,
    file: full,
    settings: {
      path: path as string[],
      ...(claudeClient !== undefined ? { claudeClient: claudeClient as string } : {}),
      ...(claudeSetupTokenCommand !== undefined
        ? { claudeSetupTokenCommand: claudeSetupTokenCommand as string[] }
        : {}),
      ...(claudeQuotaFile !== undefined ? { claudeQuotaFile: claudeQuotaFile as string } : {}),
      ...(claudeQuotaCommand !== undefined
        ? { claudeQuotaCommand: claudeQuotaCommand as string[] }
        : {}),
    },
  };
}

/**
 * Makes the settings the file holds the run's own, before its core starts:
 * where programs are searched, the one Claude client, where a setup token and
 * the Claude allowance come from. A setting the file leaves out is cleared,
 * so no earlier answer outlives the file.
 */
export function applyRunSettings(settings: RunSettings): void {
  configureSettingsPath(settings.path);
  configureClaudeClient(settings.claudeClient);
  configureClaudeSetupToken(settings.claudeSetupTokenCommand);
  configureClaudeQuotaSource(
    settings.claudeQuotaFile !== undefined
      ? { file: settings.claudeQuotaFile }
      : settings.claudeQuotaCommand !== undefined
        ? { command: settings.claudeQuotaCommand }
        : undefined,
  );
}
