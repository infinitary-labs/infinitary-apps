import { z } from "zod";

/**
 * Reported check states, shared by the forge reader and every displayed fact.
 * They stand apart from `checkSnapshot.ts`, which imports the whole message
 * catalog: the process task commands run in reads them without it
 * (docs/axi-commands/kept-process.md).
 */
export const checkStateSchema = z.enum([
  "success",
  "failure",
  "error",
  "cancelled",
  "timed_out",
  "action_required",
  "startup_failure",
  "stale",
  "skipped",
  "neutral",
  "pending",
]);
export type ForgeCheckState = z.infer<typeof checkStateSchema>;

const RED_STATES = new Set<ForgeCheckState>([
  "failure",
  "error",
  "cancelled",
  "timed_out",
  "action_required",
  "startup_failure",
  "stale",
]);
export function isRedCheckState(state: ForgeCheckState): boolean {
  return RED_STATES.has(state);
}
