import { withoutHoldWords } from "@shared/holds";
import { inSeatCommands } from "./appToolWords";

/** A refusal's words for a line the captain reads: no hold sentence, in tool names or as commands. */
export function refusalRead(text: string): string {
  return withoutHoldWords(text, inSeatCommands);
}
