import { z } from "zod";
import type { PanelTaskAttachment } from "./personal/contracts";

export const TASK_ATTACHMENTS_MAX = 50;

export const taskAttachmentSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  label: z.string().min(1).max(160),
  task: z.strictObject({
    id: z.string().min(1).max(64),
    key: z.string().min(1).max(64),
    title: z.string().min(1).max(500),
  }),
  at: z.number().int().nonnegative(),
  availability: z.enum(["available", "unavailable", "unknown"]),
  viewability: z.enum(["viewable", "unsupported", "unknown"]),
}) satisfies z.ZodType<PanelTaskAttachment>;
export type TaskAttachment = PanelTaskAttachment;
export const taskAttachmentsSchema = z.array(taskAttachmentSchema).max(TASK_ATTACHMENTS_MAX);
