import { z } from "zod";

export const routineChoiceModeSchema = z.enum(["ask", "show", "silent"]);
export type RoutineChoiceMode = z.infer<typeof routineChoiceModeSchema>;
