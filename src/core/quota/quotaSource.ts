import type { ProviderOutcome } from "./outcome";

/**
 * Where a Claude allowance comes from when one machine measures it for all
 * (docs/quota.md, "A snapshot another machine keeps"): a thin read of a
 * snapshot that machine keeps current. A source answers for one account and
 * is never the usage endpoint: this machine does not ask Anthropic per token
 * in this mode, it reads what the one place that does has already measured.
 *
 * The answer is a `ProviderOutcome`, the shape every allowance reading in the
 * app already has, so a source adds a place to read from and no new kind of
 * reading. An adapter exists per kind of place (`quotaSourceAdapters.ts`).
 */
export interface QuotaSource {
  /** A name for logs and settings errors; never an address or an account. */
  readonly id: string;
  /** One snapshot of one account, or a rejection when the place cannot answer. */
  read(account: string, signal?: AbortSignal): Promise<ProviderOutcome>;
}

/** What a turn is given: the reading, how old it is, and whether it is the freshest there is. */
export type QuotaView = {
  outcome: ProviderOutcome;
  /** How long ago the reading was taken; absent when there is no reading. */
  ageMs?: number;
  /** Held past its time to live without a renewal, or measured longer ago than `QUOTA_SNAPSHOT_STALE_MS`. */
  stale: boolean;
};

export type CachedQuota = {
  /** Never rejects and never waits longer than `QUOTA_SNAPSHOT_READ_MS`. */
  view(account: string): Promise<QuotaView>;
};

/** The place is asked again no sooner than this; a snapshot kept this long is fresh. */
export const QUOTA_SNAPSHOT_TTL_MS = 60_000;

/** A reading older than this is shown with its age and counted stale. */
export const QUOTA_SNAPSHOT_STALE_MS = 30 * 60_000;

/** The last reading is kept this long when the place is down; after it the account is unmetered. */
export const QUOTA_SNAPSHOT_LAST_KNOWN_MS = 6 * 60 * 60_000;

/** A read that takes longer is given up on, so a turn is never held for a place that is down. */
export const QUOTA_SNAPSHOT_READ_MS = 5_000;

/** Why an account reads unmetered: the place could not be asked and nothing is kept. Our own vocabulary. */
export const QUOTA_SOURCE_DOWN = "quota_source_down";

export type CachedQuotaOptions = {
  ttlMs?: number;
  staleMs?: number;
  lastKnownMs?: number;
  readMs?: number;
  now?: () => number;
};

/**
 * A source with a memory: reads within the time to live are answered from
 * what is kept, so a burst of turns asks the place once; an old reading is
 * served at once while a renewal runs behind it; a place that is down or
 * silent leaves the last reading in use, with its age, until
 * `lastKnownMs`, and then reads unmetered. Nothing here throws.
 */
export function cachedQuotaSource(source: QuotaSource, options: CachedQuotaOptions = {}): CachedQuota {
  void source;
  void options;
  return {
    view: async () => {
      throw new Error("not implemented");
    },
  };
}
