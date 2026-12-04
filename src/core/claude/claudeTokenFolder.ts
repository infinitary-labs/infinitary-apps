import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  parseSetupToken,
  registerFolderSetupTokens,
  SETUP_TOKEN_CACHE_MS,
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

export type TokenFolderScan = {
  tokens: PoolToken[];
  /** Files named like a token that were passed over, by why: a count, never a name. */
  skipped: { open: number; notOwn: number; notFile: number };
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
  const scan: TokenFolderScan = { tokens: [], skipped: { open: 0, notOwn: 0, notFile: 0 } };
  let names: string[];
  try {
    names = (await readdir(folder)).sort();
  } catch {
    return scan;
  }
  for (const name of names) {
    const account = TOKEN_FILE.exec(name)?.[1];
    if (account === undefined) continue;
    const file = join(folder, name);
    try {
      const info = await lstat(file);
      if (!info.isFile()) scan.skipped.notFile += 1;
      else if (uid !== undefined && info.uid !== uid) scan.skipped.notOwn += 1;
      else if ((info.mode & 0o077) !== 0) scan.skipped.open += 1;
      else scan.tokens.push({ account, file });
    } catch {
      scan.skipped.notFile += 1;
    }
  }
  return scan;
}

type Configured = { folder: string; explicit: boolean };

let configured: Configured | undefined;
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
      pool: { tokens: scan.tokens },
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
export function describeScan(scan: TokenFolderScan): string {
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
