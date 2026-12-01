import type { QuotaHttp } from "./http";
import type { QuotaSource } from "./quotaSource";

/**
 * The places a snapshot can be read from (docs/quota.md, "A snapshot another
 * machine keeps"): a small HTTP server that machine runs, or a file it
 * keeps current. Each answers with the usage endpoint's own JSON for one
 * account (`parseClaudeUsage`), and a body that is not that is no reading,
 * never "plenty left".
 */

/** The account's place in an address or a path. */
export const QUOTA_SOURCE_ACCOUNT_SLOT = "{account}";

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
  void options;
  throw new Error("not implemented");
}

export type FileQuotaSourceOptions = {
  id: string;
  /** The path, with `{account}` where the account goes. */
  path: string;
  now?: () => number;
};

export function fileQuotaSource(options: FileQuotaSourceOptions): QuotaSource {
  void options;
  throw new Error("not implemented");
}

/** What a run's settings file may name as the place (`claudeTokenPool.quota`). */
export type QuotaSourceSettings =
  | { url: string; allowInsecureTransport?: boolean }
  | { file: string };

/** The adapter the settings name, or why it cannot be built. */
export function quotaSourceFromSettings(settings: QuotaSourceSettings): QuotaSource {
  void settings;
  throw new Error("not implemented");
}
