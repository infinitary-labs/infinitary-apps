import { z } from "zod";

/**
 * INF-1621: the caller declares a hold, never an estimate made by the app.
 * It stands apart from `load.ts`, as `loadCommand.ts` does.
 */
export const loadDemandSchema = z.object({
  cpu: z.number().finite().positive(),
  memoryBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export type LoadDemand = z.infer<typeof loadDemandSchema>;
