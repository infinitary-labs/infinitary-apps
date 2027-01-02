import { z } from "zod";

/** Evidence for a yes travels only with the offer, never in the published story or its buttons. */
export const mergeSourceSchema = z.strictObject({
  facts: z.string().min(1),
  under: z.string().min(1),
  max: z.enum(["low", "medium"]),
  review: z.enum(["always", "medium", "none"]),
  /**
   * What each current direction's own words leave to the person, by its `d:` id: nothing, all
   * Careful work whatever its review, or this merge. Missing on an older answer, which then allows
   * no merge beside a direction.
   */
  asks: z.record(z.string(), z.enum(["no", "careful", "yes"])).optional(),
});

export const authorMergeSchema = z.object({
  autoMerge: z.boolean().optional(),
  mergeSource: mergeSourceSchema.optional(),
  requestMergeFacts: z.literal(true).optional(),
});
export type AuthorMerge = z.infer<typeof authorMergeSchema>;
