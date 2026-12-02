import type { CardAction } from "@shared/cards";

const resultPrefix = "First Mate chose";

export function routineChoiceResult(chosen: Pick<CardAction, "label" | "id">): string {
  return `${resultPrefix} "${chosen.label}" (${chosen.id}) under the routine-choice preference. Continue with that option now. This is not the captain's approval for other actions.`;
}

export function isRoutineChoiceResult(result: string): boolean {
  return result.startsWith(`${resultPrefix} "`);
}
