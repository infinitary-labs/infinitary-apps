import { readHomeSettingsFile } from "../homeSettingsFile";
import type { ThinkingLevel } from "../session/session";
import { FIRSTMATE_CAPTAIN_THINKING_LEVEL } from "./seat";

/** The key that sets the effort the first mate answers the captain at. */
export const FIRSTMATE_EFFORT_KEY = "firstmateEffort";

const EFFORTS: readonly ThinkingLevel[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * The effort the first mate answers the captain's own turns at, read once
 * from the home's settings file: its `firstmateEffort`, or medium when the
 * file is absent or holds none. A file it cannot use keeps medium and says
 * why in `note`, so a typing mistake never stops the first mate.
 */
export function readFirstmateEffort(
  userData: string,
  note: (line: string) => void = (line) => console.warn(line),
): ThinkingLevel {
  const read = readHomeSettingsFile(userData);
  if ("problem" in read) {
    note(`[firstmate] ${read.problem}; effort stays medium`);
    return FIRSTMATE_CAPTAIN_THINKING_LEVEL;
  }
  const value = read.values[FIRSTMATE_EFFORT_KEY];
  if (value === undefined) return FIRSTMATE_CAPTAIN_THINKING_LEVEL;
  if (typeof value === "string" && (EFFORTS as readonly string[]).includes(value)) {
    return value as ThinkingLevel;
  }
  note(
    `[firstmate] ${FIRSTMATE_EFFORT_KEY} in ${read.file} is not one of ${EFFORTS.join(", ")}; effort stays medium`,
  );
  return FIRSTMATE_CAPTAIN_THINKING_LEVEL;
}
