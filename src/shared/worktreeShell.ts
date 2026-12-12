import { z } from "zod";

export const worktreeShellEligibilitySchema = z.array(
  z.strictObject({
    taskId: z.string().min(1).max(64),
    availability: z.enum(["available", "unavailable"]),
  }),
);
