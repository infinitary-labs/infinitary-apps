import { z } from "zod";
import { attachmentRefSchema, keptFileRefSchema, sentFileSchema } from "./attachments.ts";
import { cardNotesSchema } from "./cardNotes.ts";

/**
 * What the card's field sent with a choice besides its words, as the record
 * keeps it (`choice-attachments.md`): the queued notes, the pasted/attached
 * files as the author read them, and the message's own copies of its pictures
 * and kept files.
 */
export const choiceCarriedRecordSchema = z.strictObject({
  notes: cardNotesSchema.optional(),
  files: z
    .string()
    .max(64 * 1024)
    .optional(),
  pictures: z.array(attachmentRefSchema).optional(),
  /** Kept copies of non-text or >5 MB files sent with this choice (`src/core/attachments.ts`). */
  keptFiles: z.array(keptFileRefSchema).optional(),
  /**
   * The text and kept files in `files`, drawn as rows; absent from a choice saved before.
   * Where a copy is kept goes on its row, never beside it: a released build reads this
   * record strictly and would drop the whole choice for a field it does not know, but
   * strips one it does not know from a row.
   */
  sentFiles: z
    .array(
      sentFileSchema.extend({
        kind: z.enum(["text", "file", "reference"]).optional(),
        path: z.string().optional(),
        sha256: z.string().optional(),
      }),
    )
    .min(1)
    .optional(),
});
export type ChoiceCarriedRecord = z.infer<typeof choiceCarriedRecordSchema>;
