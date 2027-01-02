import { z } from "zod";

/** What the lane's tries keep across a restart (`FirstmateTries`, its one writer). */
export const firstmateTriesSchema = z.object({
  unfinished: z.number().int().nonnegative(),
  /** The account and model that left them unfinished: another one starts its own count. */
  of: z.string().optional(),
  triedAt: z.number().optional(),
});
export type FirstmateTriesRecord = z.infer<typeof firstmateTriesSchema>;
