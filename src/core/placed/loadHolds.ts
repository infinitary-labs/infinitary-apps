/** The line's saved holds, `load/holds.json` under its computer's data folder. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { type Held, heldSchema } from "./loadRunCalls";

/** None where nothing was saved yet; throws when what was saved cannot be read. */
export function readHolds(file: string): Held[] {
  try {
    return z.array(heldSchema).parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Replaces the file whole, so a failed save leaves the last one. */
export function saveHolds(file: string, holds: Held[]): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.new`;
  writeFileSync(temporary, JSON.stringify(holds), { mode: 0o600 });
  renameSync(temporary, file);
}
