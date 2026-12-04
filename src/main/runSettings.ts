import { readFileSync } from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { configureClaudeClient } from "@core/claude/claudeCli";
import { configureClaudeSetupToken } from "@core/claude/claudeSetupToken";
import { configureClaudeTokenFolder } from "@core/claude/claudeTokenFolder";
import { configureClaudeTokenPool, type PoolToken } from "@core/claude/claudeTokenPool";
import { configureSettingsPath } from "@core/hostEnv";
import { configureClaudeQuotaSource } from "@core/quota/claudeQuotaSource";
import { cachedQuotaSource } from "@core/quota/quotaSource";
import { type QuotaSourceSettings, quotaSourceFromSettings } from "@core/quota/quotaSourceAdapters";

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
   * place their allowance is read from (`configureClaudeTokenPool`). It takes
   * the place of `claudeSetupTokenCommand`: a run names the one or the other.
   */
  claudeTokenPool?: { tokens: readonly PoolToken[]; quota?: QuotaSourceSettings };
  /**
   * The folder whose `<account>.token` files are the run's setup tokens
   * (`configureClaudeTokenFolder`), in place of the default folder in the
   * person's home. A program or a pool, when named, wins over it.
   */
  claudeTokenFolder?: string;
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
  "claudeTokenPool",
  "claudeTokenFolder",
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
  const { claudeTokenPool } = value as { claudeTokenPool?: unknown };
  let pool: RunSettings["claudeTokenPool"];
  if (claudeTokenPool !== undefined) {
    const poolRefusal = readTokenPool(claudeTokenPool);
    if (typeof poolRefusal === "string") return refuse(poolRefusal);
    pool = poolRefusal;
    if (claudeSetupTokenCommand !== undefined) return refuse(POOL_REFUSALS.withCommand);
  }
  const { claudeTokenFolder } = value as { claudeTokenFolder?: unknown };
  if (
    claudeTokenFolder !== undefined &&
    !(typeof claudeTokenFolder === "string" && isAbsolute(claudeTokenFolder))
  ) {
    // i18n-exempt: the refusal is logged for the person who wrote the settings file, naming its keys.
    return refuse(
      `"claudeTokenFolder" must be a full path to a folder, such as /Users/fm/.config/claude-tokens`,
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
      ...(pool !== undefined ? { claudeTokenPool: pool } : {}),
      ...(claudeTokenFolder !== undefined
        ? { claudeTokenFolder: claudeTokenFolder as string }
        : {}),
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// i18n-exempt: the refusals are logged for the person who wrote the settings file, naming its keys.
const POOL_REFUSALS = {
  shape: `"claudeTokenPool" must be an object with a list of "tokens", such as { "tokens": [{ "account": "mel@example.com", "file": "/Users/fm/.config/claude-tokens/mel.token" }] }`,
  unknown: (key: string) => `"claudeTokenPool" holds a setting Infinitary does not know, "${key}"`,
  entryUnknown: (key: string) =>
    `"${key}" is not a setting of an entry in "claudeTokenPool.tokens"; a token's value belongs in the file the entry names, never in this file`,
  account: `every entry in "claudeTokenPool.tokens" needs an "account": the name the allowance is read under`,
  file: `every entry in "claudeTokenPool.tokens" needs a "file" that is a full path to the file holding its token`,
  twice: `an account is named twice in "claudeTokenPool.tokens"; keep one entry each`,
  quotaShape: `"claudeTokenPool.quota" must be an object holding a "url" or a "file"`,
  quotaUnknown: (key: string) =>
    `"claudeTokenPool.quota" holds a setting Infinitary does not know, "${key}"`,
  both: `"claudeTokenPool.quota" names both a "url" and a "file"; keep one`,
  insecure: `"claudeTokenPool.quota.allowInsecureTransport" must be true or false`,
  quotaFile: `"claudeTokenPool.quota.file" must be a full path, such as /var/quota/{account}.json`,
  quotaNone: `"claudeTokenPool.quota" must name a "url" or a "file", with {account} where the account goes`,
  quotaSource: (reason: string) => `"claudeTokenPool.quota": ${reason}`,
  withCommand: `"claudeSetupTokenCommand" and "claudeTokenPool" both name where the setup token comes from; keep one`,
};

/**
 * The pool `"claudeTokenPool"` names, or the sentence that says why it cannot
 * be used. A token's own value is never in this file and never in a refusal:
 * an entry names the account and the file the person keeps the token in.
 */
function readTokenPool(value: unknown): RunSettings["claudeTokenPool"] | string {
  if (!isRecord(value)) return POOL_REFUSALS.shape;
  const unknown = Object.keys(value).find((key) => key !== "tokens" && key !== "quota");
  if (unknown !== undefined) return POOL_REFUSALS.unknown(unknown);
  const { tokens, quota } = value;
  if (!Array.isArray(tokens) || tokens.length === 0) return POOL_REFUSALS.shape;
  const accounts = new Set<string>();
  const entries: PoolToken[] = [];
  for (const entry of tokens) {
    if (!isRecord(entry)) return POOL_REFUSALS.shape;
    const extra = Object.keys(entry).find((key) => key !== "account" && key !== "file");
    if (extra !== undefined) return POOL_REFUSALS.entryUnknown(extra);
    const { account, file } = entry;
    if (typeof account !== "string" || account.trim() === "") return POOL_REFUSALS.account;
    if (typeof file !== "string" || !isAbsolute(file)) return POOL_REFUSALS.file;
    if (accounts.has(account)) return POOL_REFUSALS.twice;
    accounts.add(account);
    entries.push({ account, file });
  }
  if (quota === undefined) return { tokens: entries };
  if (!isRecord(quota)) return POOL_REFUSALS.quotaShape;
  const unknownQuota = Object.keys(quota).find(
    (key) => key !== "url" && key !== "file" && key !== "allowInsecureTransport",
  );
  if (unknownQuota !== undefined) return POOL_REFUSALS.quotaUnknown(unknownQuota);
  const { url, file, allowInsecureTransport } = quota;
  if (url !== undefined && file !== undefined) return POOL_REFUSALS.both;
  if (allowInsecureTransport !== undefined && typeof allowInsecureTransport !== "boolean") {
    return POOL_REFUSALS.insecure;
  }
  let place: QuotaSourceSettings;
  if (typeof url === "string") {
    place = { url, ...(allowInsecureTransport === true ? { allowInsecureTransport: true } : {}) };
  } else if (typeof file === "string" && isAbsolute(file)) {
    place = { file };
  } else if (file !== undefined) {
    return POOL_REFUSALS.quotaFile;
  } else {
    return POOL_REFUSALS.quotaNone;
  }
  try {
    quotaSourceFromSettings(place);
  } catch (error) {
    return POOL_REFUSALS.quotaSource((error as Error).message);
  }
  return { tokens: entries, quota: place };
}

/**
 * Makes the settings the file holds the run's own, before its core starts:
 * where programs are searched, the one Claude client, where a setup token (or
 * a pool of them) and the Claude allowance come from. A setting the file leaves out is cleared,
 * so no earlier answer outlives the file.
 */
export function applyRunSettings(settings: RunSettings): void {
  configureSettingsPath(settings.path);
  configureClaudeClient(settings.claudeClient);
  configureClaudeSetupToken(settings.claudeSetupTokenCommand);
  const pool = settings.claudeTokenPool;
  configureClaudeTokenPool(
    pool
      ? {
          tokens: pool.tokens,
          ...(pool.quota ? { quota: cachedQuotaSource(quotaSourceFromSettings(pool.quota)) } : {}),
        }
      : undefined,
  );
  configureClaudeTokenFolder(settings.claudeTokenFolder);
  configureClaudeQuotaSource(
    settings.claudeQuotaFile !== undefined
      ? { file: settings.claudeQuotaFile }
      : settings.claudeQuotaCommand !== undefined
        ? { command: settings.claudeQuotaCommand }
        : undefined,
  );
}
