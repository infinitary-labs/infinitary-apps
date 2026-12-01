import { readFile, stat } from "node:fs/promises";
import { type HostProgram, runHostProgram } from "../hostProgram";
import type { ProviderOutcome } from "./outcome";
import { parseClaudeUsage } from "./providers/claude";

/**
 * A Claude allowance reading the person supplies from outside
 * (docs/quota.md, "A reading from outside"): a file they keep current, or a
 * program that prints one. It is opt-in, named in the run's settings file
 * (`claudeQuotaFile` or `claudeQuotaCommand`), and while it is named it takes
 * the place of the usage endpoint's reading for Claude: the credential is not
 * resolved for it and the endpoint is not asked.
 *
 * What it holds is the usage endpoint's own answer - the same JSON, the same
 * `limits`, `five_hour` and `seven_day` windows, each a used percent and a
 * reset time - so one reader (`parseClaudeUsage`) serves both, and a source
 * can be a saved copy of what the endpoint said, or built from anything else
 * that knows the numbers.
 *
 * A source that cannot answer is never papered over with the endpoint's
 * reading or with a zero: the row says it could not be read, and why.
 * A file is as old as its own modification time says, and the row says so
 * ("measured 3 hours ago"); the app judges no age too old, the person reads it.
 */
export type ClaudeQuotaSource = { file: string } | { command: HostProgram };

/** How long a program may take to answer; a hung one must not hang a refresh. */
export const QUOTA_SOURCE_TIMEOUT_MS = 10_000;

/** A source is never read again sooner than this: refreshes come on focus and on a clock. */
export const QUOTA_SOURCE_CACHE_MS = 15_000;

/** The most a file or a program's answer may hold; a reading is a few hundred bytes. */
export const QUOTA_SOURCE_MAX_BYTES = 256 * 1024;

/** The reasons a row names when its source cannot be used: our own vocabulary. */
export const QUOTA_SOURCE_FAILED = "quota_source_failed";
export const QUOTA_SOURCE_UNRECOGNIZED = "schema_unrecognized";

/** Reads a program's answer; a stand-in for tests. */
export type RunQuotaSourceCommand = (command: HostProgram) => Promise<string>;

export type ReadClaudeQuotaSourceOptions = {
  run?: RunQuotaSourceCommand;
  now?: () => number;
};

type Cached = { key: string; at: number; outcome: ProviderOutcome };

let configured: ClaudeQuotaSource | undefined;
let cache: Cached | undefined;
let pending: { key: string; read: Promise<ProviderOutcome> } | undefined;

/**
 * The source a run's settings file names, set before anything asks for a
 * reading. No source, no reading from outside: the endpoint is asked as before.
 */
export function configureClaudeQuotaSource(source: ClaudeQuotaSource | undefined): void {
  configured = source ? structuredClone(source) : undefined;
  cache = undefined;
  pending = undefined;
}

/** Whether a run named a source at all. */
export function claudeQuotaSourceConfigured(): boolean {
  return configured !== undefined;
}

const failed = (reason: string): ProviderOutcome => ({
  status: "unavailable",
  windows: [],
  reason,
});

/** One answer's JSON read as a usage reading, or why it is none. */
export function claudeQuotaFromBody(body: unknown, now: number): ProviderOutcome {
  const { windows, credits } = parseClaudeUsage(body, now);
  // A body with no window is not "nothing left" and not "plenty left": it is not a reading.
  if (windows.length === 0) return failed(QUOTA_SOURCE_UNRECOGNIZED);
  return { status: "ok", windows, ...(credits ? { credits } : {}) };
}

/** One answer's text read as a usage reading, or why it is none. */
export function claudeQuotaFromText(text: string, now: number): ProviderOutcome {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return failed(QUOTA_SOURCE_UNRECOGNIZED);
  }
  return claudeQuotaFromBody(body, now);
}

async function readFileSource(path: string, now: number): Promise<ProviderOutcome> {
  const info = await stat(path);
  if (!info.isFile() || info.size > QUOTA_SOURCE_MAX_BYTES) return failed(QUOTA_SOURCE_FAILED);
  const outcome = claudeQuotaFromText(await readFile(path, "utf8"), now);
  // The reading was taken when the file was last written, not when it was read.
  return outcome.status === "ok"
    ? { ...outcome, measuredAt: Math.min(now, Math.round(info.mtimeMs)) }
    : outcome;
}

async function readCommandSource(
  command: HostProgram,
  now: number,
  run: RunQuotaSourceCommand,
): Promise<ProviderOutcome> {
  return claudeQuotaFromText(await run(command), now);
}

/**
 * The reading the configured source gives now, or undefined when none is
 * configured. A source that fails, is too old or holds no reading gives a
 * row that says so, never the endpoint's answer in its place. The answer is
 * kept for a moment so a burst of refreshes reads the source once.
 */
export async function readClaudeQuotaSource(
  options: ReadClaudeQuotaSourceOptions = {},
): Promise<ProviderOutcome | undefined> {
  const source = configured;
  if (!source) return undefined;
  const key = JSON.stringify(source);
  const now = (options.now ?? Date.now)();
  if (cache && cache.key === key && now - cache.at < QUOTA_SOURCE_CACHE_MS) return cache.outcome;
  if (pending && pending.key === key) return pending.read;
  const run =
    options.run ??
    ((command) =>
      runHostProgram(command, {
        timeoutMs: QUOTA_SOURCE_TIMEOUT_MS,
        maxBytes: QUOTA_SOURCE_MAX_BYTES,
      }));
  const read = (
    "file" in source
      ? readFileSource(source.file, now)
      : readCommandSource(source.command, now, run)
  ).catch(() => failed(QUOTA_SOURCE_FAILED));
  pending = { key, read };
  const outcome = await read;
  if (pending?.read === read) {
    pending = undefined;
    if (configured && JSON.stringify(configured) === key) cache = { key, at: now, outcome };
  }
  return outcome;
}
