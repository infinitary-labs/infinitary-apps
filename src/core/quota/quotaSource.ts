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
  /** How soon the place is asked again; `QUOTA_SNAPSHOT_TTL_MS`. */
  ttlMs?: number;
  /** The age past which a reading is called stale; `QUOTA_SNAPSHOT_STALE_MS`. */
  staleMs?: number;
  /** The age past which a reading is not used at all; `QUOTA_SNAPSHOT_LAST_KNOWN_MS`. */
  lastKnownMs?: number;
  /** The most one read may take; `QUOTA_SNAPSHOT_READ_MS`. */
  readMs?: number;
  now?: () => number;
};

/** What no reading means: not plenty left and not spent, so the account runs unmetered. */
const unmetered = (): ProviderOutcome => ({
  status: "unavailable",
  windows: [],
  reason: QUOTA_SOURCE_DOWN,
});

type Kept = {
  /** The last reading that was one: an `ok` answer with a window in it. */
  reading?: ProviderOutcome & { measuredAt: number };
  /** When that reading was read from the place, which is not when it was measured. */
  fetchedAt?: number;
  /** When the place was last asked, whether or not it answered. */
  askedAt?: number;
  /** The last ask got no reading. */
  failed: boolean;
  /** The ask on its way; one at a time per account. */
  inflight?: Promise<void>;
};

/**
 * A source with a memory: reads within the time to live are answered from
 * what is kept, so a burst of turns asks the place once; an old reading is
 * served at once while a renewal runs behind it; a place that is down or
 * silent leaves the last reading in use, with its age, until
 * `lastKnownMs`, and then reads unmetered. Nothing here throws, and a turn
 * waits at most `readMs`, and only when there is nothing to serve: the
 * place is asked again no sooner than the time to live even when it failed,
 * so a place that is down costs one wait per time to live, not one per turn.
 */
export function cachedQuotaSource(
  source: QuotaSource,
  options: CachedQuotaOptions = {},
): CachedQuota {
  const ttlMs = options.ttlMs ?? QUOTA_SNAPSHOT_TTL_MS;
  const staleMs = options.staleMs ?? QUOTA_SNAPSHOT_STALE_MS;
  const lastKnownMs = options.lastKnownMs ?? QUOTA_SNAPSHOT_LAST_KNOWN_MS;
  const readMs = options.readMs ?? QUOTA_SNAPSHOT_READ_MS;
  const now = options.now ?? (() => Date.now());
  const kept = new Map<string, Kept>();

  const ask = async (account: string): Promise<ProviderOutcome | undefined> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUp = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(undefined);
      }, readMs);
    });
    let read: Promise<ProviderOutcome | undefined>;
    try {
      read = source.read(account, controller.signal).catch(() => undefined);
    } catch {
      read = Promise.resolve(undefined);
    }
    try {
      return await Promise.race([read, giveUp]);
    } finally {
      clearTimeout(timer);
    }
  };

  const renew = (account: string, entry: Kept): Promise<void> => {
    entry.askedAt = now();
    const run = (async () => {
      try {
        const outcome = await ask(account);
        if (outcome && outcome.status === "ok" && outcome.windows.length > 0) {
          const at = now();
          entry.reading = { ...outcome, measuredAt: outcome.measuredAt ?? at };
          entry.fetchedAt = at;
          entry.failed = false;
        } else {
          // An answer that is not a reading never replaces the one that is kept.
          entry.failed = true;
        }
      } finally {
        entry.inflight = undefined;
      }
    })();
    entry.inflight = run;
    return run;
  };

  const due = (entry: Kept, at: number): boolean =>
    entry.askedAt === undefined || at - entry.askedAt >= ttlMs;

  const usable = (entry: Kept, at: number): boolean =>
    entry.reading !== undefined && Math.max(0, at - entry.reading.measuredAt) <= lastKnownMs;

  const describe = (entry: Kept, at: number): QuotaView => {
    const { reading } = entry;
    if (!reading || !usable(entry, at)) return { outcome: unmetered(), stale: false };
    const ageMs = Math.max(0, at - reading.measuredAt);
    const renewalOwed = entry.fetchedAt === undefined || at - entry.fetchedAt >= ttlMs;
    return { outcome: reading, ageMs, stale: entry.failed || renewalOwed || ageMs > staleMs };
  };

  return {
    async view(account) {
      let entry = kept.get(account);
      if (!entry) {
        entry = { failed: false };
        kept.set(account, entry);
      }
      const at = now();
      if (usable(entry, at)) {
        // Serve what is held now; the renewal lands behind it.
        if (!entry.inflight && due(entry, at)) void renew(account, entry);
        return describe(entry, at);
      }
      // Nothing to serve: wait for the ask that is owed, which is bounded, or read unmetered.
      if (entry.inflight) await entry.inflight;
      else if (due(entry, at)) await renew(account, entry);
      return describe(entry, now());
    },
  };
}
