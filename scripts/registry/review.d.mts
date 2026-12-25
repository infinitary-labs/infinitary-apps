import type { Listing } from "../../src/shared/listings.ts";

export const REVIEWER: { readonly model: string; readonly tools: readonly string[] };
export const READINGS: Record<"harm" | "match", readonly string[]>;
export type Submission = { listing: Listing; files: { path: string; text: string }[]; report?: string };
export type Reading = { answer?: unknown; error?: string; refused?: string[]; limited?: boolean; tokens?: unknown };
export type ReviewVerdict = { result: string; reason: string };
export function systemPrompt(reading: string): string;
export function submissionText(input: Submission, mark?: string): string;
export function review(input: Submission, ask: (reading: string, message: string) => Promise<Reading>): Promise<ReviewVerdict>;
export function claudeAsk(options: {
  claude: string;
  cwd: string;
  home: string;
  token?: string;
  usage?: (reading: string, read: Reading) => void;
}): (reading: string, message: string) => Promise<Reading>;
