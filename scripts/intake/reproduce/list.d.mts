import type { LabEntry } from "./settle.mjs";
import type { Tries } from "./who-tries.mjs";
export const BUGS_PER_DAY: number;
export const BUGS_PER_RUN: number;
export const TRIES: number;
export const KEEP_DAYS: number;
export const RUNNERS: { linux: string; mac: string; windows: string };
export type LedgerEntry = { number: number; actAt: string; tag: string; runner: string; run: number; startedAt: string };
export type Task = { version: string | null; steps: string[]; seen: string; expected: string; errors: string[] };
export type LabDigest = Task & { actAt: string; platform?: string | null; needsMac?: boolean | null };
export type Picked = { number: number; actAt: string; id: string; tag: string; runner: string; build: boolean; task: Task };
export function tagOf(version: string | null | undefined, tags: string[]): string | null;
export function runnerOf(digest: Pick<LabDigest, "platform" | "needsMac">): string | null;
/** What keeps GitHub from trying a bug: no steps, no version with a tag, or a system it has no machine for. */
export type CannotTry = "noDigest" | "noVersion" | "noMachine";
export function cannotTry(digest: Partial<LabDigest> | undefined, tags: string[] | null): CannotTry | null;
export function taskOf(digest: Task): Task;
export function pick(input: {
  items: { number: number; labels: string[]; tries?: Tries }[];
  digests: Map<number, LabDigest>;
  tags: string[];
  ledger?: LedgerEntry[];
  results?: Pick<LabEntry, "number" | "actAt" | "status" | "endedAt">[];
  now: number;
  run: number;
}): { picked: Picked[]; ledger: LedgerEntry[]; skipped: Record<"settled" | CannotTry | "notGitHubs" | "later", number>; limited: boolean };
