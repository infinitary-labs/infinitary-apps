import { readFile, stat } from "node:fs/promises";
import { claudeQuotaFromBody, QUOTA_SOURCE_MAX_BYTES } from "./claudeQuotaSource";
import { createQuotaHttp, isSuccess, type QuotaHttp } from "./http";
import type { ProviderOutcome } from "./outcome";
import type { QuotaSource } from "./quotaSource";

/**
 * The places a snapshot can be read from (docs/quota.md, "A snapshot another
 * machine keeps"): a small HTTP server that machine runs, or a file it
 * keeps current. Each answers with the usage endpoint's own JSON for one
 * account (`parseClaudeUsage`), and a body that is not that is no reading,
 * never "plenty left". A body may say when it was measured, in `measuredAt`
 * or `fetchedAt`; without that, an address's answer is dated by the moment it
 * was read and a file's by its own modification time.
 *
 * A place that cannot answer rejects, so the cache (`cachedQuotaSource`)
 * keeps the reading it holds instead of replacing it with nothing.
 */

/** The account's place in an address or a path. */
export const QUOTA_SOURCE_ACCOUNT_SLOT = "{account}";

const HTTP_PLACE = "http";
const FILE_PLACE = "file";

/** The time a snapshot's own body says it was measured, in ms, or undefined. */
function measuredAtOf(body: unknown, now: number): number | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const raw = record.measuredAt ?? record.fetchedAt;
  let ms: number | undefined;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // Seconds since the epoch are eleven digits until 5138; milliseconds are thirteen.
    ms = raw < 1e11 ? raw * 1000 : raw;
  } else if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) ms = parsed;
  }
  // A clock that runs ahead of ours does not make a reading from the future.
  return ms === undefined ? undefined : Math.min(now, Math.round(ms));
}

/** The reading a snapshot's JSON is, dated; an outcome that is no reading is passed through undated. */
function readingOf(body: unknown, now: number, fallbackAt: number): ProviderOutcome {
  const outcome = claudeQuotaFromBody(body, now);
  if (outcome.status !== "ok") return outcome;
  return { ...outcome, measuredAt: measuredAtOf(body, now) ?? Math.min(now, fallbackAt) };
}

function withAccount(template: string, account: string): string {
  return template.split(QUOTA_SOURCE_ACCOUNT_SLOT).join(encodeURIComponent(account));
}

export type HttpQuotaSourceOptions = {
  id: string;
  /** The address, with `{account}` where the account goes, percent-encoded. */
  url: string;
  /** A plain `http:` address is refused unless the person says it is meant. */
  allowInsecureTransport?: boolean;
  http?: QuotaHttp;
  now?: () => number;
};

export function httpQuotaSource(options: HttpQuotaSourceOptions): QuotaSource {
  const { id, url } = options;
  if (!url.includes(QUOTA_SOURCE_ACCOUNT_SLOT)) {
    // i18n-exempt: a refusal logged for the person who wrote the settings, naming its keys.
    throw new Error(`the address needs ${QUOTA_SOURCE_ACCOUNT_SLOT} where the account goes`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url.split(QUOTA_SOURCE_ACCOUNT_SLOT).join("account"));
  } catch {
    // i18n-exempt: a refusal logged for the person who wrote the settings, naming its keys.
    throw new Error("the address is not an address");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    // i18n-exempt: a refusal logged for the person who wrote the settings, naming its keys.
    throw new Error("the address must be http or https");
  }
  if (parsed.protocol === "http:" && options.allowInsecureTransport !== true) {
    // i18n-exempt: a refusal logged for the person who wrote the settings, naming its keys.
    throw new Error(
      'the address is plain http; set "allowInsecureTransport": true to say that is meant',
    );
  }
  const http = options.http ?? createQuotaHttp();
  const now = options.now ?? (() => Date.now());
  return {
    id,
    async read(account, signal) {
      const response = await http(withAccount(url, account), {
        ...(signal ? { signal } : {}),
        limitBytes: QUOTA_SOURCE_MAX_BYTES,
      });
      // The cache keeps what it holds when the place errors; nothing here turns an error into a reading.
      if (!isSuccess(response.status))
        throw new Error(`quota snapshot answered ${response.status}`);
      const at = now();
      return readingOf(response.json, at, at);
    },
  };
}

export type FileQuotaSourceOptions = {
  id: string;
  /** The path, with `{account}` where the account goes. */
  path: string;
  now?: () => number;
};

/** An account is one file's name: no folder in it, nothing that climbs out of one. */
const SAFE_ACCOUNT = /^[^\\/\0]+$/;

export function fileQuotaSource(options: FileQuotaSourceOptions): QuotaSource {
  const { id, path } = options;
  if (!path.includes(QUOTA_SOURCE_ACCOUNT_SLOT)) {
    // i18n-exempt: a refusal logged for the person who wrote the settings, naming its keys.
    throw new Error(`the path needs ${QUOTA_SOURCE_ACCOUNT_SLOT} where the account goes`);
  }
  const now = options.now ?? (() => Date.now());
  return {
    id,
    async read(account) {
      if (!SAFE_ACCOUNT.test(account) || account === "." || account === "..") {
        throw new Error("quota snapshot account is not a file name");
      }
      const file = path.split(QUOTA_SOURCE_ACCOUNT_SLOT).join(account);
      const info = await stat(file);
      if (!info.isFile() || info.size > QUOTA_SOURCE_MAX_BYTES) {
        throw new Error("quota snapshot is not a readable file");
      }
      let body: unknown;
      try {
        body = JSON.parse(await readFile(file, "utf8"));
      } catch {
        return readingOf(undefined, now(), now());
      }
      return readingOf(body, now(), Math.round(info.mtimeMs));
    },
  };
}

/** What a run's settings file may name as the place (`claudeTokenPool.quota`). */
export type QuotaSourceSettings =
  | { url: string; allowInsecureTransport?: boolean }
  | { file: string };

/** The adapter the settings name, or an error saying why it cannot be built. */
export function quotaSourceFromSettings(settings: QuotaSourceSettings): QuotaSource {
  return "file" in settings
    ? fileQuotaSource({ id: FILE_PLACE, path: settings.file })
    : httpQuotaSource({
        id: HTTP_PLACE,
        url: settings.url,
        ...(settings.allowInsecureTransport ? { allowInsecureTransport: true } : {}),
      });
}
