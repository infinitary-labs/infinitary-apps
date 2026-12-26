import { z } from "zod";
import type { MergeWay } from "./batches";

/**
 * How a finished task's work is written where it merges on a person's own
 * computer (`landTaskWork`), per repository; absent reads as `merge`
 * (docs/project-files.md, "Settings").
 */
export const mergeWaySchema = z.enum(["merge", "squash", "rebase"]) satisfies z.ZodType<MergeWay>;
