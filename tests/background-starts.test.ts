import { expect, it } from "vitest";
import { readsFile, startProblems, startsIn } from "../scripts/background-starts";

const at = (path: string, text: string) => startsIn(path, text);
const names = (problems: string[]) => problems.map((problem) => problem.split(": ")[0]);

it("finds a start nothing waits for, and none in work that is waited for, kept or owned", () => {
  const found = at(
    "src/core/a.ts",
    [
      "void save();",
      "setInterval(() => void this.read(), 5);",
      "save().catch(() => {});",
      "void (async () => save())();",
      "await save();",
      "const kept = save().then(read);",
      "return save().then(read);",
      "void (await save());",
      "void 0;",
      'background.start("save", save());',
    ].join("\n"),
  );
  expect(found.map(({ line, call }) => `${line} ${call}`)).toEqual([
    "1 save()",
    "2 this.read()",
    "3 save().catch()",
    "4 (a function)()",
  ]);
  expect(readsFile("src/core/background.ts")).toBe(false);
  expect(readsFile("src/core/a.test.ts")).toBe(false);
  expect(readsFile("src/core/orchestrator/a.ts")).toBe(true);
});

it("refuses a start the base does not hold, also in the place of one that went", () => {
  const base = at("src/core/a.ts", "void save();\nvoid read();\nvoid read();");
  // Moved to another file, as a split does, and one of them gone: the list shrank.
  expect(startProblems(at("src/core/b.ts", "void save();\nvoid read();"), base)).toEqual([]);
  // One went and another came.
  expect(names(startProblems(at("src/core/a.ts", "void save();\nvoid drop();"), base))).toEqual([
    "src/core/a.ts:2",
  ]);
  // One more of a call the base holds, named where it is new.
  const more = [...base, ...at("src/core/b.ts", "void save();")];
  expect(names(startProblems(more, base))).toEqual(["src/core/b.ts:1"]);
});
