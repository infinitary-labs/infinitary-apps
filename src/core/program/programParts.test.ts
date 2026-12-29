// #3154: a key in the home's settings file sets how many parts one program
// keeps open at once; with none, or one it cannot use, the runner's cap stays.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readProgramParts } from "./programParts";

function home(file?: string): string {
  const dir = scratchDir("infinitary-program-parts-");
  if (file !== undefined) writeFileSync(join(dir, "settings.json"), file);
  return dir;
}

describe("a program's parts at once from the home's settings file", () => {
  it("names none, saying nothing, when the home has no settings file or no such key", () => {
    const notes: string[] = [];
    expect(readProgramParts(home(), (line) => notes.push(line))).toBeUndefined();
    expect(
      readProgramParts(home('{ "firstmateEffort": "high" }'), (line) => notes.push(line)),
    ).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it("takes the number the file names", () => {
    expect(readProgramParts(home('{ "programParts": 1 }'), () => {})).toBe(1);
    expect(readProgramParts(home('{ "programParts": 48 }'), () => {})).toBe(48);
  });

  it("names none and says why for a file it cannot use", () => {
    for (const file of [
      "{ programParts: 48",
      "[]",
      '{ "programParts": 0 }',
      '{ "programParts": -4 }',
      '{ "programParts": 2.5 }',
      '{ "programParts": "48" }',
      '{ "programParts": null }',
    ]) {
      const notes: string[] = [];
      expect(readProgramParts(home(file), (line) => notes.push(line))).toBeUndefined();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain("parts at once follow the processors");
    }
  });
});
