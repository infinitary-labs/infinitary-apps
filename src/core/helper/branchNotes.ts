import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { placedTaskIdSchema } from "@shared/work";
import { z } from "zod";

const branchNoteSchema = z.object({
  branch: z.string().min(1),
  origin: z.string().optional(),
  pushOrigin: z.string().optional(),
  workingBranch: z.string().min(1).optional(),
  /** The host's number for the account the project uses (`forge-accounts`). */
  account: z.string().min(1).optional(),
});

export type BranchNote = z.infer<typeof branchNoteSchema>;

export const branchNoteSuffix = /\.json$/;

export async function readBranchNote(dir: string, task: string): Promise<BranchNote | undefined> {
  if (!placedTaskIdSchema.safeParse(task).success) return undefined;
  const text = await readFile(join(dir, `${task}.json`), "utf8").catch(() => "");
  const parsed = branchNoteSchema.safeParse(text ? JSON.parse(text) : undefined);
  return parsed.success ? parsed.data : undefined;
}
