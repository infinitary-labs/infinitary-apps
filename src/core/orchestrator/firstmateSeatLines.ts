import { commandWaitedOn } from "@shared/plainProblem";
import { catalogEntry } from "@shared/providers";

export function formatFlagshipError(
  model: { provider: string; id: string } | undefined | null,
  error: string,
): string {
  const trimmed = error.trim();
  if (!trimmed) return "unknown error";
  // The app's own slowness: naming the model would blame it.
  if (!model || commandWaitedOn(trimmed) !== undefined) return trimmed;
  const name = catalogEntry(model.provider)?.name ?? model.provider;
  const prefix = `${name} ${model.id}: `;
  if (trimmed.startsWith(prefix)) return trimmed;
  return `${prefix}${trimmed}`;
}

/**
 * The feed line once the seat moves by itself to another account of the
 * same provider (ladder rung 1, or off credits): the account it moved to,
 * and why.
 */
export function seatSiblingLine(to: string, why: string): string {
  return `Your first mate moved to ${to} - ${why}`;
}
