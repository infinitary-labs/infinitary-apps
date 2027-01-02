import type { Meta, Json } from "./gate.mjs";
import type { Closing, Find } from "./closing.mjs";
import type { GitHubReader } from "./github.mjs";
export type Ready = { find: Find; digest?: Json; passed?: string };
export type CloseOutcome = { number: number; outcome: string; failed: boolean; disposition?: string | null; why?: string };
export function heldNow(input: { decision: Closing; meta?: Meta | null; now: number }): string | null;
export function postClosings(input: {
  github: unknown;
  gh: Pick<GitHubReader, "read" | "readAll">;
  owner: string;
  repo: string;
  closings: readonly Ready[];
  mainCloses: () => Promise<boolean>;
  now?: () => number;
  pause?: (ms: number) => Promise<unknown>;
}): Promise<{ outcomes: CloseOutcome[]; owed: boolean }>;
export function readClosings(dir: string): Ready[];
export function closesOnMain(gh: Pick<GitHubReader, "read">, own?: boolean): Promise<boolean>;
export function closeRun(input: { github: unknown; context: { repo: { owner: string; repo: string } }; core: unknown; dir: string; temp: string }): Promise<{ owed: boolean }>;
