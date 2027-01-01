import { z } from "zod";

/** The most characters an id of a task, and of a card, has. */
const TASK_ID_MAX = 64;
const CARD_ID_MAX = 128;

const MINIMIZED_ROW = "minimized-card:";

/** Stable id for the presentation-only row of a card with no task (`presentBoard`, ./taskWaiting.ts). */
export const minimizedRowId = (cardId: string): string => `${MINIMIZED_ROW}${cardId}`;

/** The id a board row goes by: its task's, or the one `minimizedRowId` gives a card with no task. */
export const boardRowIdSchema = z
  .string()
  .min(1)
  .max(MINIMIZED_ROW.length + CARD_ID_MAX)
  .refine((id) => id.length <= TASK_ID_MAX || id.startsWith(MINIMIZED_ROW));
