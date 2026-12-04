import { readFile } from "node:fs/promises";
import { readClaudeQuotaSource } from "../quota/claudeQuotaSource";
import type { ProviderOutcome } from "../quota/outcome";
import type { CachedQuota, QuotaView } from "../quota/quotaSource";
import { parseSetupToken, registerSetupTokenPool, SETUP_TOKEN_CACHE_MS } from "./claudeSetupToken";

/**
 * Several Claude setup tokens, one of which a turn runs on
 * (docs/claude-client.md, "A pool of setup tokens"). Each token is a file the
 * person keeps (`claude setup-token` made it) beside the account it belongs
 * to; which one a turn uses is the one with the most allowance left,
 * according to a quota source (`quotaSource.ts`), the snapshot one machine
 * keeps for all. With no source, or a source that is down, the tokens are
 * unmetered and the first readable one in the settings' order is used: a
 * turn is never held for a reading.
 *
 * A token's value is read here and handed to the code that starts a client,
 * and goes nowhere else: not a log, not a setting, not a message. Nothing in
 * this module logs at all.
 */

export type PoolToken = { account: string; file: string };

export type TokenPool = {
  tokens: readonly PoolToken[];
  /** Where each account's allowance is read from; absent means every token is unmetered. */
  quota?: CachedQuota;
};

export type PoolPick = {
  account: string;
  token: string;
  /** The reading the pick was made on; absent when no quota source is named. */
  view?: QuotaView;
};

export type ReadPoolOptions = {
  /** Reads one token file's text; a stand-in for tests. */
  readFile?: (path: string) => Promise<string>;
  now?: () => number;
  /** A pool to pick from in place of the configured one; the token folder's own. */
  pool?: TokenPool;
};

let configured: TokenPool | undefined;
let kept: { at: number; pick: Promise<PoolPick | undefined> } | undefined;

/**
 * Names the pool every launch picks from, or clears it with undefined (a
 * run's settings, src/main/runSettings.ts). It stands in for the one program
 * that prints a token (`claudeSetupTokenCommand`).
 */
export function configureClaudeTokenPool(pool: TokenPool | undefined): void {
  configured = pool && pool.tokens.length > 0 ? pool : undefined;
  kept = undefined;
  registerSetupTokenPool(
    configured ? { read: async () => (await pooledPick())?.token } : undefined,
  );
}

export function claudeTokenPoolConfigured(): boolean {
  return configured !== undefined;
}

/** The smallest share left across a reading's windows: the one that stops the account first. */
export function headroomOf(outcome: ProviderOutcome): number | undefined {
  if (outcome.status !== "ok") return undefined;
  const shares = outcome.windows
    .map((window) => window.percentRemaining)
    .filter((share): share is number => typeof share === "number" && Number.isFinite(share));
  return shares.length > 0 ? Math.min(...shares) : undefined;
}

/**
 * Plenty first, most left first; then accounts that cannot be read, in the
 * settings' order, because nothing says they are spent; then accounts known
 * to be spent, the one with the most left first. The settings' order breaks
 * every tie.
 */
function rank(headroom: number | undefined): number {
  if (headroom === undefined) return 1;
  return headroom > 0 ? 0 : 2;
}

const readToken = async (
  file: string,
  read: (path: string) => Promise<string>,
): Promise<string | undefined> => {
  try {
    return parseSetupToken(await read(file));
  } catch {
    // A file that is gone or unreadable is a token not in the pool today; the next one is tried.
    return undefined;
  }
};

/** The token a turn runs on, and the account it belongs to; undefined when none is readable. */
export async function pickPoolToken(options: ReadPoolOptions = {}): Promise<PoolPick | undefined> {
  const pool = options.pool ?? configured;
  if (!pool) return undefined;
  const read = options.readFile ?? ((path: string) => readFile(path, "utf8"));
  const found = (
    await Promise.all(
      pool.tokens.map(async (entry, index) => ({
        entry,
        index,
        token: await readToken(entry.file, read),
      })),
    )
  ).flatMap((candidate) =>
    candidate.token === undefined ? [] : [{ ...candidate, token: candidate.token }],
  );
  if (found.length === 0) return undefined;
  const quota = pool.quota;
  if (!quota) {
    const first = found[0];
    return first ? { account: first.entry.account, token: first.token } : undefined;
  }
  const ranked = (
    await Promise.all(
      found.map(async (candidate) => {
        const view = await quota.view(candidate.entry.account);
        return { ...candidate, view, headroom: headroomOf(view.outcome) };
      }),
    )
  ).sort(
    (a, b) =>
      rank(a.headroom) - rank(b.headroom) ||
      (b.headroom ?? 0) - (a.headroom ?? 0) ||
      a.index - b.index,
  );
  const best = ranked[0];
  return best ? { account: best.entry.account, token: best.token, view: best.view } : undefined;
}

/**
 * The pick, kept for `SETUP_TOKEN_CACHE_MS` like a program's answer: health
 * is asked for often, and a launch must see the same token the account's
 * identity was read on. The account changes between turns, never within one
 * check.
 */
async function pooledPick(options: ReadPoolOptions = {}): Promise<PoolPick | undefined> {
  const at = (options.now ?? (() => Date.now()))();
  if (kept && at - kept.at < SETUP_TOKEN_CACHE_MS) return kept.pick;
  const pick = pickPoolToken(options);
  const mine = { at, pick };
  kept = mine;
  // A pick that finds nothing is not kept: a token file that appears is used on the next ask.
  void pick.then((made) => {
    if (made === undefined && kept === mine) kept = undefined;
  });
  return pick;
}

/** The reading for the account the pool is on now, for its row in Settings. */
export async function poolQuotaReading(
  options: ReadPoolOptions = {},
): Promise<ProviderOutcome | undefined> {
  const quota = configured?.quota;
  if (!quota) return undefined;
  const picked = (await pooledPick(options))?.view;
  if (picked) return picked.outcome;
  // No token file is readable today; the snapshot still answers for the first account.
  const first = configured?.tokens[0];
  return first ? (await quota.view(first.account)).outcome : undefined;
}

/**
 * The Claude allowance a home's row shows, supplied from outside
 * (`outsideReading`, src/core/quota/fetchQuota.ts): the pool's snapshot when
 * a pool names a quota source, else the file or program a run's settings
 * name, else nothing, and then the usage endpoint is asked as before. While
 * a pool names a source this machine never asks the usage endpoint, nor
 * resolves a credential for it: the one machine that measures does.
 */
export async function claudeOutsideReading(now: number): Promise<ProviderOutcome | undefined> {
  return (await poolQuotaReading({ now: () => now })) ?? readClaudeQuotaSource({ now: () => now });
}
