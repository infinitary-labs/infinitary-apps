import { z } from "zod";

const memberSchema = z.object({ taskId: z.string(), head: z.string() });

/**
 * What one version of a change adds by itself, worked out once when that version is
 * offered for merging and read by every later step (docs/forge.md, "A change's own work").
 */
export const ownWorkSchema = z.object({
  /** The change's version this was worked out for; it says nothing of any other. */
  head: z.string(),
  /** The commit the version is built on: everything under it that is not its own, joined. */
  base: z.string(),
  /**
   * The change's own work as one commit: the version's files on its base, less the change's own
   * earlier versions that base holds and that have not merged (`earlier`).
   */
  commit: z.string(),
  /**
   * What a batch carries instead where two parts of the base clash: the same work on a base that
   * keeps both sides marked, so a line the author took from one of them is never carried as the
   * change's own.
   */
  carried: z.string().optional(),
  /** The batch or practice version it was built on, with the changes that version carried, in commit order. */
  on: z.object({ head: z.string(), members: z.array(memberSchema) }).optional(),
  /** Each other change under it, at the version it holds. */
  under: z.array(memberSchema),
  /**
   * Those of `under` that only their own merge approval names, by their ids or replayed by a
   * rebase. Left out of this work, so it goes in without them only once they stand by themselves.
   */
  approved: z.array(memberSchema).optional(),
  /** The change's own earlier versions its base holds that had not merged, oldest first, with the commit that carried each. */
  earlier: z.array(z.object({ head: z.string(), commit: z.string() })).optional(),
  /** The generated files that taking those out clashed in, which kept the base's copy. */
  kept: z.array(z.string()).optional(),
});
export type OwnWork = z.infer<typeof ownWorkSchema>;
