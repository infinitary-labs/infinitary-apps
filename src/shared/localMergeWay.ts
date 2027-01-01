import { z } from "zod";

/**
 * How a finished task's work is written where it merges on a person's own
 * computer (`landTaskWork`), per repository; absent reads as `merge`
 * (docs/project-files.md, "Settings").
 */
export const localMergeWaySchema = z.enum(["merge", "squash", "rebase"]);
export type LocalMergeWay = z.infer<typeof localMergeWaySchema>;
