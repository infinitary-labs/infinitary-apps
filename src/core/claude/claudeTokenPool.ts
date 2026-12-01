import type { ProviderOutcome } from "../quota/outcome";
import type { CachedQuota, QuotaView } from "../quota/quotaSource";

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
 * and goes nowhere else: not a log, not a setting, not a message.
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
  /** The reading the pick was made on; absent when the account was unmetered. */
  view?: QuotaView;
};

export type ReadPoolOptions = {
  readFile?: (path: string) => Promise<string>;
};

let configured: TokenPool | undefined;

/** Names the pool every launch picks from, or clears it with undefined (a run's settings, src/main/runSettings.ts). */
export function configureClaudeTokenPool(pool: TokenPool | undefined): void {
  configured = pool && pool.tokens.length > 0 ? pool : undefined;
}

export function claudeTokenPoolConfigured(): boolean {
  return configured !== undefined;
}

/** The smallest share left across a reading's windows: the one that stops the account first. */
export function headroomOf(outcome: ProviderOutcome): number | undefined {
  void outcome;
  throw new Error("not implemented");
}

/** The token a turn runs on, and the account it belongs to; undefined when none is readable. */
export async function pickPoolToken(options: ReadPoolOptions = {}): Promise<PoolPick | undefined> {
  void options;
  throw new Error("not implemented");
}

/** The reading for the account the pool is on now, for its row in Settings. */
export async function poolQuotaReading(
  options: ReadPoolOptions = {},
): Promise<ProviderOutcome | undefined> {
  void options;
  throw new Error("not implemented");
}

/**
 * The Claude allowance a home's row shows, supplied from outside
 * (`outsideReading`, src/core/quota/fetchQuota.ts): the pool's snapshot when
 * a pool is named, else the file or program a run's settings name, else
 * nothing, and then the usage endpoint is asked as before.
 */
export async function claudeOutsideReading(now: number): Promise<ProviderOutcome | undefined> {
  void now;
  throw new Error("not implemented");
}
