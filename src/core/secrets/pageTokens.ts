import * as m from "@shared/i18n/messages.generated";

/**
 * Ephemeral challenge tokens bound from a task's own browser page for direct
 * handoff to a protected Secrets process without exposing values to agent
 * output, transcripts, logs or files.
 */

export const BROWSER_TOKEN_PREFIX = "browser-token:";

export function isBrowserTokenRef(ref: string): boolean {
  return ref.startsWith(BROWSER_TOKEN_PREFIX);
}

/** Metadata of one bound browser token, never its value. */
export type BoundToken = {
  ref: string;
  site: string;
  field: string;
  expiresAt: number;
};

/** One task's ephemeral browser tokens. */
export type TaskPageTokens = {
  /** Read metadata without consuming; undefined when absent, expired or already used. */
  peek: (ref: string) => BoundToken | undefined;
  /** Consume once and return a fresh buffer copy, zeroing the stored copy; undefined when unavailable. */
  consume: (ref: string) => Buffer | undefined;
};

/** The task browsers' ephemeral tokens owner (`src/core/browser/ephemeralTokens.ts`). */
export type PageTokens = {
  forTask: (task: string) => TaskPageTokens;
};

/** Short display label for approval cards and checked facts. */
export function boundTokenLabel(token: Pick<BoundToken, "site" | "field">): string {
  return m.secretsChallengeToken({ field: token.field, site: token.site });
}

export function boundTokenIdentity(token: BoundToken): {
  ref: string;
  label: string;
  environment: string;
} {
  return {
    ref: token.ref,
    label: m.secretsChallengeTokenLabel(),
    environment: `${token.field} on ${token.site}`,
  };
}

/** Resolve metadata for every browser-token ref in `env`, or undefined if any is missing/expired. */
export function peekEnvTokens(
  env: Record<string, string>,
  taskTokens: TaskPageTokens | undefined,
): BoundToken[] | undefined {
  const refs = [...new Set(Object.values(env).filter(isBrowserTokenRef))].sort();
  if (refs.length === 0) return [];
  if (!taskTokens) return undefined;
  const tokens: BoundToken[] = [];
  for (const ref of refs) {
    const token = taskTokens.peek(ref);
    if (!token) return undefined;
    tokens.push(token);
  }
  return tokens;
}

/** Re-check that every bound token in `tokens` is still valid and unconsumed. */
export function tokensCurrent(
  tokens: readonly BoundToken[],
  taskTokens: TaskPageTokens | undefined,
): boolean {
  if (tokens.length === 0) return true;
  return !!taskTokens && tokens.every((one) => !!taskTokens.peek(one.ref));
}

/** Match `env` token refs against supplied remote `BoundToken` metadata. */
export function matchBoundTokens(
  env: Record<string, string>,
  supplied: readonly BoundToken[] | undefined,
): BoundToken[] | undefined {
  const tokenRefs = [...new Set(Object.values(env).filter(isBrowserTokenRef))].sort();
  if (tokenRefs.length === 0) return supplied?.length ? undefined : [];
  if (!supplied || supplied.length !== tokenRefs.length) return undefined;
  const byRef = new Map(supplied.map((one) => [one.ref, one]));
  const matched: BoundToken[] = [];
  for (const ref of tokenRefs) {
    const token = byRef.get(ref);
    if (!token) return undefined;
    matched.push(token);
  }
  return matched;
}

/**
 * Consume each distinct browser-token ref in `env` once and populate `values`
 * with independent buffers; returns false and zeroes newly added buffers if
 * any token expired or was already consumed.
 */
export function consumeEnvTokens(
  env: Readonly<Record<string, string>>,
  taskTokens: TaskPageTokens | undefined,
  values: Record<string, Buffer>,
): boolean {
  const entries = Object.entries(env).filter(([, ref]) => isBrowserTokenRef(ref));
  if (entries.length === 0) return true;
  if (!taskTokens) return false;
  const consumed = new Map<string, Buffer>();
  const added: string[] = [];
  try {
    for (const [name, ref] of entries) {
      let value = consumed.get(ref);
      if (!value) {
        value = taskTokens.consume(ref);
        if (!value) {
          for (const key of added) {
            values[key]?.fill(0);
            delete values[key];
          }
          return false;
        }
        consumed.set(ref, value);
      }
      values[name] = Buffer.from(value);
      added.push(name);
    }
    return true;
  } finally {
    for (const value of consumed.values()) value.fill(0);
  }
}
