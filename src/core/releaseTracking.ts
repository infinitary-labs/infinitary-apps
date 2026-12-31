import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { ReleaseIdentity, ReleaseTrackingRecord } from "@shared/releaseTracking";
import { compareSemver, parseSemver } from "@shared/semver";

/**
 * Durable version tracking (docs/release-notes.md "Version tracking"): the
 * app records which logical version last ran, so a later build can say what is
 * new since. This keeps the record and shows nothing; the startup note
 * (`releaseNotes/startup.ts`) uses it for every launch that writes no note.
 *
 * The baseline is the previous successfully reconciled launch. An installed
 * version that never opened is not recoverable from today's installer, and an
 * unreadable version is never recorded: nothing here invents a previous
 * version.
 */

export type TrackingStore = {
  getReleaseTracking(): ReleaseTrackingRecord;
  setReleaseTracking(record: ReleaseTrackingRecord): void;
};

export type LaunchOutcome =
  /** First known baseline; recorded silently. */
  | "seeded"
  /** Same logical version as the baseline: a restart, a reinstall or a channel switch. */
  | "unchanged"
  | "upgraded"
  /** A compatible downgrade: the lower version becomes the baseline. */
  | "downgraded"
  /** The running version is not a SemVer, so nothing was recorded. */
  | "unreadable";

/**
 * Maximum prefix of `release-notes.json` read synchronously to extract the
 * top-level `release` header. Packaged catalogs are tens of megabytes because
 * of historical `releases` manifests, while `buildCatalog` always writes
 * `{ schema, release: { version, sourceCommit }, ... }` in the first ~150 bytes.
 */
const HEADER_READ_BYTES = 4096;

function skipWhitespace(text: string, index: number): number {
  let i = index;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) i += 1;
    else break;
  }
  return i;
}

function scanJsonString(text: string, start: number): number {
  if (text.charCodeAt(start) !== 34) return -1;
  let i = start + 1;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === 34) return i + 1;
    i += 1;
  }
  return -1;
}

function scanJsonValue(text: string, start: number): number {
  const i = skipWhitespace(text, start);
  if (i >= text.length) return -1;
  const ch = text.charCodeAt(i);
  if (ch === 34) return scanJsonString(text, i);
  if (ch === 123 || ch === 91) {
    const open = ch;
    const close = ch === 123 ? 125 : 93;
    let depth = 1;
    let pos = i + 1;
    while (pos < text.length && depth > 0) {
      const c = text.charCodeAt(pos);
      if (c === 34) {
        pos = scanJsonString(text, pos);
        if (pos === -1) return -1;
        continue;
      }
      if (c === open) depth += 1;
      else if (c === close) depth -= 1;
      pos += 1;
    }
    return depth === 0 ? pos : -1;
  }
  let pos = i;
  while (pos < text.length) {
    const c = text.charCodeAt(pos);
    if (c === 44 || c === 125 || c === 93 || c === 32 || c === 9 || c === 10 || c === 13) break;
    pos += 1;
  }
  return pos > i ? pos : -1;
}

function extractTopLevelRelease(
  head: string,
): { version?: unknown; sourceCommit?: unknown } | null {
  let i = skipWhitespace(head, 0);
  if (head.charCodeAt(i) !== 123) return null;
  i += 1;
  while (i < head.length) {
    i = skipWhitespace(head, i);
    if (i >= head.length || head.charCodeAt(i) === 125) return null;
    const keyEnd = scanJsonString(head, i);
    if (keyEnd === -1) return null;
    const key = JSON.parse(head.slice(i, keyEnd)) as string;
    i = skipWhitespace(head, keyEnd);
    if (head.charCodeAt(i) !== 58) return null;
    const valueStart = skipWhitespace(head, i + 1);
    const valueEnd = scanJsonValue(head, valueStart);
    if (valueEnd === -1) return null;
    if (key === "release") {
      if (head.charCodeAt(valueStart) !== 123) return null;
      const parsed = JSON.parse(head.slice(valueStart, valueEnd)) as unknown;
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as { version?: unknown; sourceCommit?: unknown })
        : null;
    }
    i = skipWhitespace(head, valueEnd);
    if (head.charCodeAt(i) !== 44) return null;
    i += 1;
  }
  return null;
}

/** The source commit a packaged build was made from, or null when it carries none. */
export function bundledSource(resourcesDir: string, version: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(join(resourcesDir, "release-notes.json"), "r");
    // Read one byte past HEADER_READ_BYTES so a small file that fits whole can
    // still be parsed directly even if its keys are not in buildCatalog's order.
    const buffer = Buffer.allocUnsafe(HEADER_READ_BYTES + 1);
    let total = 0;
    while (total < buffer.length) {
      const n = readSync(fd, buffer, total, buffer.length - total, total);
      if (n === 0) break;
      total += n;
    }
    let release: { version?: unknown; sourceCommit?: unknown } | null = null;
    if (total <= HEADER_READ_BYTES) {
      const catalog = JSON.parse(buffer.subarray(0, total).toString("utf8")) as {
        release?: { version?: unknown; sourceCommit?: unknown };
      };
      release =
        typeof catalog === "object" && catalog !== null && !Array.isArray(catalog)
          ? (catalog.release ?? null)
          : null;
    } else {
      release = extractTopLevelRelease(buffer.subarray(0, HEADER_READ_BYTES).toString("utf8"));
    }
    return release?.version === version && typeof release.sourceCommit === "string"
      ? release.sourceCommit
      : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Closing a read-only descriptor after reading needs no recovery.
      }
    }
  }
}

/**
 * Records this launch. The previous identity is read before the new one is
 * written and returned through `previous`, so the step that later builds the
 * upgrade note reads the true boundary.
 */
export function recordLaunch(
  store: TrackingStore,
  running: { version: string; source: string | null },
  now: () => number,
): { outcome: LaunchOutcome; previous: ReleaseIdentity | null } {
  if (!parseSemver(running.version)) return { outcome: "unreadable", previous: null };
  const record = store.getReleaseTracking();
  const baseline = record.baseline;
  const identity: ReleaseIdentity = {
    version: running.version,
    source: running.source,
    recordedAt: now(),
  };
  if (baseline && parseSemver(baseline.version) && baseline.version === running.version)
    return { outcome: "unchanged", previous: baseline };
  const known = baseline && parseSemver(baseline.version) ? baseline : null;
  store.setReleaseTracking({ ...record, baseline: identity, previous: known });
  if (!known) return { outcome: "seeded", previous: null };
  return {
    outcome: (compareSemver(running.version, known.version) ?? 0) > 0 ? "upgraded" : "downgraded",
    previous: known,
  };
}
