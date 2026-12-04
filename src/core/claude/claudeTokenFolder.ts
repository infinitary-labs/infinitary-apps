import { chmod, lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  ClaudeTokenFolderView,
  ClaudeTokenRoute,
  TokenPassReason,
} from "@shared/claudeTokenFolder";
import {
  parseSetupToken,
  registerFolderSetupTokens,
  SETUP_TOKEN_CACHE_MS,
  setupTokenDigest,
  setupTokenRoute,
} from "./claudeSetupToken";
import { type PoolToken, pickPoolToken } from "./claudeTokenPool";

/**
 * Claude setup tokens a person already keeps in one folder on this Mac
 * (docs/claude-client.md, "A folder of setup tokens"): no sign-in screen, no
 * paste and no shell to ask. Every file there named `<account>.token`, owned
 * by the person and readable by nobody else, is a member of the pool, under
 * the name before `.token`; the folder is listed again on every pick, so a
 * token that is added, replaced or removed is in use within the pick's
 * thirty seconds.
 *
 * A file that is not the person's own, is open to the group or the world, is
 * a link, is empty or holds no token (a `.bak` or `.new` copy never matches
 * the name) is passed over and counted, never read further. This module logs
 * a count and never a name or a value.
 */

/** Where the person's tokens are when no settings file says: beside their other tool configuration. */
export const DEFAULT_TOKEN_FOLDER_PARTS = [".config", "claude-tokens"] as const;

const TOKEN_FILE = /^([^.][^/\\]*)\.token$/;
/** A name that ends in `.token` but is not a token's (a hidden file): said in Settings, never read. A `.bak` or `.new` copy is left unsaid, since it is meant to be ignored. */
const TOKEN_LIKE = /\.token$/;

export type PassedFile = { name: string; reason: TokenPassReason };

export type TokenFolderScan = {
  tokens: PoolToken[];
  /** Files named like a token that were passed over, by why: a count, never a name. */
  skipped: { open: number; notOwn: number; notFile: number };
  /** The same files by name and plain reason, for Settings; a log line never carries these. */
  passed: PassedFile[];
};

type FolderDeps = {
  /** The owner a token file must have; a stand-in for tests. */
  uid?: number | undefined;
  log?: (line: string) => void;
};

export function defaultTokenFolder(home: string = homedir()): string {
  return join(home, ...DEFAULT_TOKEN_FOLDER_PARTS);
}

/** The usable token files in a folder, in name order; a folder that is not there holds none. */
export async function scanTokenFolder(
  folder: string,
  deps: FolderDeps = {},
): Promise<TokenFolderScan> {
  const uid = "uid" in deps ? deps.uid : process.getuid?.();
  const scan: TokenFolderScan = {
    tokens: [],
    skipped: { open: 0, notOwn: 0, notFile: 0 },
    passed: [],
  };
  let names: string[];
  try {
    names = (await readdir(folder)).sort();
  } catch {
    return scan;
  }
  for (const name of names) {
    const account = TOKEN_FILE.exec(name)?.[1];
    if (account === undefined) {
      if (TOKEN_LIKE.test(name)) scan.passed.push({ name, reason: "bad-name" });
      continue;
    }
    const file = join(folder, name);
    try {
      const info = await lstat(file);
      if (info.isSymbolicLink()) {
        scan.skipped.notFile += 1;
        scan.passed.push({ name, reason: "link" });
      } else if (!info.isFile()) {
        scan.skipped.notFile += 1;
        scan.passed.push({ name, reason: "not-file" });
      } else if (uid !== undefined && info.uid !== uid) {
        scan.skipped.notOwn += 1;
        scan.passed.push({ name, reason: "not-own" });
      } else if ((info.mode & 0o077) !== 0) {
        scan.skipped.open += 1;
        scan.passed.push({ name, reason: "open" });
      } else scan.tokens.push({ account, file });
    } catch {
      scan.skipped.notFile += 1;
      scan.passed.push({ name, reason: "not-file" });
    }
  }
  return scan;
}

type Configured = { folder: string; explicit: boolean };

let configured: Configured | undefined;
/** The account the person pinned in Settings: tried first, before any other token in the folder. */
let pinned: string | undefined;
let kept: { at: number; token: Promise<string | undefined> } | undefined;
let lastLogged = "";

/**
 * Names the folder a run reads (its settings file's `claudeTokenFolder`), or
 * clears it with undefined. A folder named here is not replaced by the
 * default (`adoptDefaultTokenFolder`).
 */
export function configureClaudeTokenFolder(
  folder: string | undefined,
  deps: FolderDeps = {},
): void {
  configured = folder ? { folder, explicit: true } : undefined;
  start(deps);
}

/**
 * The folder every Mac has by default, unless a settings file named another:
 * called as the core starts, so a Dock launch reads the person's tokens
 * without asking their shell.
 */
export function adoptDefaultTokenFolder(home: string = homedir(), deps: FolderDeps = {}): void {
  if (configured?.explicit) return;
  configured = { folder: defaultTokenFolder(home), explicit: false };
  start(deps);
}

function start(deps: FolderDeps): void {
  kept = undefined;
  lastLogged = "";
  registerFolderSetupTokens(configured ? { read: () => pickFromFolder(deps) } : undefined);
}

/** The folder in use, for a line that says where tokens come from. */
export function claudeTokenFolder(): string | undefined {
  return configured?.folder;
}

/** Whether a run's settings named the folder, rather than the default one. */
export function claudeTokenFolderIsNamed(): boolean {
  return configured?.explicit === true;
}

/**
 * Pins one account of the folder (or none): a launch tries its token before
 * any other. The next launch reads the folder again, so the choice is in use
 * at once.
 */
export function configureClaudeTokenPin(account: string | undefined): void {
  pinned = account;
  forgetTokenFolderPick();
}

export function claudeTokenPin(): string | undefined {
  return pinned;
}

/** Reads the folder again on the next ask: a token was added, fixed or pinned. */
export function forgetTokenFolderPick(): void {
  kept = undefined;
}

/** The folder's tokens in the order a launch tries them: the pinned account first, the rest in name order. */
export function inLaunchOrder(tokens: readonly PoolToken[]): PoolToken[] {
  const first = pinned === undefined ? undefined : tokens.find((entry) => entry.account === pinned);
  return first ? [first, ...tokens.filter((entry) => entry !== first)] : [...tokens];
}

function pickFromFolder(deps: FolderDeps): Promise<string | undefined> {
  const now = Date.now();
  if (kept && now - kept.at < SETUP_TOKEN_CACHE_MS) return kept.token;
  const folder = configured?.folder;
  if (!folder) return Promise.resolve(undefined);
  const token = (async () => {
    const scan = await scanTokenFolder(folder, deps);
    // i18n-exempt: a log line a developer reads, never shown in the app.
    const log = deps.log ?? ((line: string) => console.info(`[claude-tokens] ${line}`));
    const line = describeScan(scan);
    if (line !== lastLogged) {
      lastLogged = line;
      log(line);
    }
    const pick = await pickPoolToken({
      pool: { tokens: inLaunchOrder(scan.tokens) },
      readFile: (path) => readFile(path, "utf8"),
    });
    return pick ? parseSetupToken(pick.token) : undefined;
  })();
  const mine = { at: now, token };
  kept = mine;
  // Nothing found is not kept: a token that appears is used on the next ask.
  void token.then((found) => {
    if (found === undefined && kept === mine) kept = undefined;
  });
  return token;
}

/** One plain line: how many tokens the folder gave and how many files were passed over, no names. */
export function describeScan(scan: Pick<TokenFolderScan, "tokens" | "skipped">): string {
  const { open, notOwn, notFile } = scan.skipped;
  // i18n-exempt: a log line a developer reads, never shown in the app.
  const passed = [
    open > 0 ? `${open} readable by others` : "",
    notOwn > 0 ? `${notOwn} owned by someone else` : "",
    notFile > 0 ? `${notFile} not a plain file` : "",
  ].filter(Boolean);
  // i18n-exempt: a log line a developer reads, never shown in the app.
  const base = `the token folder holds ${scan.tokens.length} usable token${scan.tokens.length === 1 ? "" : "s"}`;
  return passed.length > 0 ? `${base}; passed over: ${passed.join(", ")}` : base;
}

/** What `describeTokenFolder` reads besides the folder; stand-ins for tests. */
export type TokenFolderInputs = FolderDeps & {
  /** The environment whose `CLAUDE_CODE_OAUTH_TOKEN` is reported as set (a launch never uses it: `claudeEnvFor` strips it). */
  env?: NodeJS.ProcessEnv;
  /** Whether a guided add can start (the Claude client is installed and this is not Windows). */
  canAdd?: boolean;
};

/**
 * What Settings shows: the folder, each token's health and digest, the files
 * passed over and why, and which route the next launch takes. It reads the
 * folder afresh and hands the files to the same ordering a launch uses, so
 * the token it marks in use is the token a launch picks. A value is read
 * only to be checked and digested; it never leaves this function.
 */
export async function describeTokenFolder(
  inputs: TokenFolderInputs = {},
): Promise<ClaudeTokenFolderView> {
  const folder = configured?.folder ?? defaultTokenFolder();
  const scan = await scanTokenFolder(folder, inputs);
  let exists = true;
  try {
    await readdir(folder);
  } catch {
    exists = false;
  }
  const read = await Promise.all(
    inLaunchOrder(scan.tokens).map(async (entry) => {
      let token: string | undefined;
      try {
        token = parseSetupToken(await readFile(entry.file, "utf8"));
      } catch {
        token = undefined;
      }
      return { account: entry.account, token };
    }),
  );
  const first = read.find((entry) => entry.token !== undefined)?.account;
  const named = setupTokenRoute();
  const route: ClaudeTokenRoute =
    named === "program" || named === "pool"
      ? "run-settings"
      : first !== undefined
        ? "folder"
        : "sign-in";
  const tokens = read
    .map((entry) => ({
      account: entry.account,
      ...(entry.token === undefined ? {} : { digest: setupTokenDigest(entry.token) }),
      health: entry.token === undefined ? ("unusable" as const) : ("usable" as const),
      inUse: route === "folder" && entry.account === first,
      pinned: entry.account === pinned,
    }))
    .sort((a, b) => a.account.localeCompare(b.account));
  return {
    folder,
    folderSource: configured?.explicit ? "run-settings" : "default",
    exists,
    tokens,
    passedOver: scan.passed.map((file) => ({ ...file, fixable: file.reason === "open" })),
    route,
    ...(pinned === undefined ? {} : { pinned }),
    pinnedUnusable:
      pinned !== undefined && !read.some((entry) => entry.account === pinned && entry.token),
    terminalTokenSet: Boolean((inputs.env ?? process.env).CLAUDE_CODE_OAUTH_TOKEN?.trim()),
    canAdd: inputs.canAdd === true,
  };
}

/**
 * Makes a token file readable by its owner alone again: only a file this scan
 * passed over for being open, so a link or a file another person owns is never
 * touched. Returns whether it was changed.
 */
export async function makeTokenFilePrivate(name: string, deps: FolderDeps = {}): Promise<boolean> {
  const folder = configured?.folder ?? defaultTokenFolder();
  const scan = await scanTokenFolder(folder, deps);
  if (!scan.passed.some((file) => file.name === name && file.reason === "open")) return false;
  try {
    await chmod(join(folder, name), 0o600);
  } catch {
    return false;
  }
  forgetTokenFolderPick();
  return true;
}
