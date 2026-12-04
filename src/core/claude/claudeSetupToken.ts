import { createHash } from "node:crypto";
import { type HostProgram, runHostProgram } from "../hostProgram";

/**
 * A Claude setup token: the long-lived token `claude setup-token` prints for
 * a Claude subscription, which a run hands to the client as
 * `CLAUDE_CODE_OAUTH_TOKEN` in place of an interactive sign-in
 * (docs/claude-client.md, "A Claude setup token").
 *
 * Where it comes from is the person's own program, named in the run's
 * settings file (`claudeSetupTokenCommand`, an argument list that runs
 * without a shell): the token never sits in a file of ours, in the
 * environment of the app or in a log. This module runs that program, keeps
 * its answer for a moment, and hands the value only to the code that starts
 * a client. Everything else sees a digest (`setupTokenDigest`).
 *
 * A run with no terminal has no `CLAUDE_CODE_OAUTH_TOKEN` of the person's
 * own to take (`claudeEnvFor` keeps only the one their shell sets), and no
 * shell to ask when a settings file names the folders. This is the way in
 * for such a run, and it is per client: the session that asked for it gets
 * it, nothing else, and it wins over a token the shell set.
 */

/** The program that prints the token: an executable's full path, then its arguments. */
export type SetupTokenCommand = HostProgram;

/** How long a program may take to answer; a hung keychain prompt must not hang a launch. */
export const SETUP_TOKEN_TIMEOUT_MS = 10_000;

/** A token is never read again sooner than this: health is asked for often, a program is not free. */
export const SETUP_TOKEN_CACHE_MS = 30_000;

/** The most a program may print; a token is a few hundred characters. */
const MAX_OUTPUT_BYTES = 8 * 1024;

/** One token: no whitespace, long enough to be one. What the client does with it is its own business. */
const TOKEN_SHAPE = /^[A-Za-z0-9._~+/=-]{20,2048}$/;

/** Runs the program and returns what it printed; a stand-in for tests. */
export type RunSetupTokenCommand = (command: SetupTokenCommand) => Promise<string>;

const runCommand: RunSetupTokenCommand = (command) =>
  runHostProgram(command, { timeoutMs: SETUP_TOKEN_TIMEOUT_MS, maxBytes: MAX_OUTPUT_BYTES });

/** The value of one printout, or undefined when it is not one token. */
export function parseSetupToken(printed: string): string | undefined {
  const token = printed.trim();
  return TOKEN_SHAPE.test(token) ? token : undefined;
}

/** A token's stand-in everywhere but the launch: equal tokens, equal digests, nothing of the value. */
export function setupTokenDigest(token: string): string {
  return createHash("sha256").update(`setup-token\0${token}`).digest("hex").slice(0, 16);
}

/** The text with every occurrence of the token taken out, for a line that may go to a log. */
export function redactSetupToken(text: string, token: string | undefined): string {
  // i18n-exempt: a marker left in a log line, read by a developer, never shown in the app.
  return token ? text.split(token).join("[setup token]") : text;
}

type Cached = { command: string; at: number; token: string | undefined };

let configured: SetupTokenCommand | undefined;
let cache: Cached | undefined;
let pending: { command: string; read: Promise<string | undefined> } | undefined;

/**
 * The program a run's settings file names (`claudeSetupTokenCommand`), set
 * before anything asks for a token. No program, no setup token: the account
 * reads its sign-in as before.
 */
export function configureClaudeSetupToken(command: SetupTokenCommand | undefined): void {
  configured = command && command.length > 0 ? [...command] : undefined;
  cache = undefined;
  pending = undefined;
}

/**
 * Several tokens in place of the one program (`claudeTokenPool.ts` registers
 * itself here, so this module never imports it): the pool answers which token
 * a launch uses, and a run names the program or the pool, never both.
 */
export type SetupTokenPool = {
  read(): Promise<string | undefined>;
  /**
   * The account is chosen, not picked: when this source reads no token the
   * account is signed out (`setupTokenPinned`), never read from the
   * subscription sign-in instead.
   */
  pinned?: boolean;
};

let pool: SetupTokenPool | undefined;
/** The accounts a person keeps in Settings (`claudeAccounts.ts`); a run's settings file wins over them. */
let app: SetupTokenPool | undefined;

export function registerAppSetupTokens(next: SetupTokenPool | undefined): void {
  app = next;
}

/**
 * The tokens a person already keeps in a folder on this Mac
 * (`claudeTokenFolder.ts`): read when nothing above names a token, and before
 * any token their shell sets, so the account never depends on a shell that
 * did not answer.
 */
let folder: SetupTokenPool | undefined;

export function registerFolderSetupTokens(next: SetupTokenPool | undefined): void {
  folder = next;
}

/**
 * Whether the account is pinned to a token the app keeps: with a pin, a
 * token that cannot be read means no account, never the sign-in another
 * login holds (docs/claude-accounts.md).
 */
export function setupTokenPinned(): boolean {
  if (pool || configured) return false;
  return app?.pinned === true;
}

/** The token one program prints now, read the way a run's configured program is. */
export async function readSetupTokenFrom(
  command: SetupTokenCommand,
  run: RunSetupTokenCommand = runCommand,
): Promise<string | undefined> {
  return run(command).then(
    (printed) => parseSetupToken(printed),
    () => undefined,
  );
}

export function registerSetupTokenPool(next: SetupTokenPool | undefined): void {
  pool = next;
}

/** The program a run's settings file names, when it names one. */
export function setupTokenProgram(): SetupTokenCommand | undefined {
  return configured;
}

/** Whether a run named a program or a pool at all, which is when the account shows a setup token. */
export function setupTokenConfigured(): boolean {
  return configured !== undefined || pool !== undefined || app !== undefined;
}

export type ReadSetupTokenOptions = {
  run?: RunSetupTokenCommand;
  now?: () => number;
};

/**
 * The token the configured program prints now, or undefined when none is
 * configured, the program fails or it prints something that is not one
 * token. A failure reads as no token: the account then reads its
 * subscription sign-in, and nothing says why in a log that could hold more.
 */
export async function readSetupToken(
  options: ReadSetupTokenOptions = {},
): Promise<string | undefined> {
  if (pool) return pool.read();
  const command = configured;
  if (!command) {
    const own = await app?.read();
    if (own !== undefined || app?.pinned === true) return own;
    return folder?.read();
  }
  const key = JSON.stringify(command);
  const now = (options.now ?? Date.now)();
  if (cache && cache.command === key && now - cache.at < SETUP_TOKEN_CACHE_MS) return cache.token;
  if (pending && pending.command === key) return pending.read;
  const read = (options.run ?? runCommand)(command).then(
    (printed) => parseSetupToken(printed),
    () => undefined,
  );
  pending = { command: key, read };
  const token = await read;
  if (pending?.read === read) {
    pending = undefined;
    if (configured && JSON.stringify(configured) === key) cache = { command: key, at: now, token };
  }
  return token;
}
