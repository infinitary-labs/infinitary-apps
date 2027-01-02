import { z } from "zod";

/** Evidence for a yes travels only with the offer, never in the published story or its buttons. */
export const mergeSourceSchema = z.strictObject({
  facts: z.string().min(1),
  under: z.string().min(1),
  max: z.enum(["low", "medium"]),
  review: z.enum(["always", "medium", "none"]),
});

export const authorMergeSchema = z.object({
  autoMerge: z.boolean().optional(),
  mergeSource: mergeSourceSchema.optional(),
  requestMergeFacts: z.literal(true).optional(),
});
export type AuthorMerge = z.infer<typeof authorMergeSchema>;
