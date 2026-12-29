import { readHomeSettingsFile } from "../homeSettingsFile";

/** The key that sets how many parts one program keeps open at once. */
export const PROGRAM_PARTS_KEY = "programParts";

/**
 * How many parts one program keeps open at once, read once from the home's
 * settings file: its `programParts`, or undefined when the file is absent or
 * holds none, which leaves the runner's own cap (`PROGRAM_PARTS_CAP`). A file
 * it cannot use leaves that cap too and says why in `note`, so a typing
 * mistake never stops a program.
 */
export function readProgramParts(
  userData: string,
  note: (line: string) => void = (line) => console.warn(line),
): number | undefined {
  const read = readHomeSettingsFile(userData);
  if ("problem" in read) {
    note(`[program] ${read.problem}; parts at once follow the processors`);
    return undefined;
  }
  const value = read.values[PROGRAM_PARTS_KEY];
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) return value;
  note(
    `[program] ${PROGRAM_PARTS_KEY} in ${read.file} is not a whole number of at least 1; parts at once follow the processors`,
  );
  return undefined;
}
