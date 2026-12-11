import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resources";
import type { ProcessPass, ProcessReading } from "./processResources";

export const ATTRIBUTION_BUDGET_MS = 1_000;
export const ATTRIBUTION_DEADLINE_MS = RESOURCE_READ_TIMEOUT_MS / 2;

export type ProcessBounds = {
  began: number;
  ended: number;
  memoryStarted: number;
  memoryEnded: number;
};
export type ProcessWindow = { first: ProcessReading[]; firstAt: number; elapsedMs: number };

export function processWindow(first: ProcessPass, last: ProcessPass): ProcessWindow | undefined {
  if (!first.rows) return undefined;
  return { first: first.rows, firstAt: first.beganWall, elapsedMs: last.ended - first.ended };
}
