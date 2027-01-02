import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CREWMATE_TOOLS } from "../pi/crewmateTaskTools";
import { appToolAxi, type JsonSchema } from "./appToolCommands";
import { CREW_COMMAND_TABLE } from "./appToolRegistry";
import { runTaskAxiCli } from "./cli";

// Formal verification (bounded check), intent: issue #4068 - two tasks wrote one file name to a
// shared folder, and the app published the other project's words.
// Rule: a command that publishes reads a file only from its task's own folders and working copy,
// in whatever form the file is named, and reads each of those.
// Bound: every flag of the six commands below, given a path bare and as @path, with each of the
// fifteen paths below. A form reads a file when it says it cannot read one that is missing, and
// says so of none that is there.
const PUBLISHING = [
  ["infinitary-card-axi", "emit"],
  ["infinitary-change-axi", "prepare"],
  ["infinitary-change-axi", "open"],
  ["infinitary-change-axi", "check"],
  ["infinitary-change-axi", "merge-card"],
  ["infinitary-forge-axi", "write"],
] as const;

// A refused command sets the process's exit code, which is this run's own.
afterEach(() => {
  process.exitCode = undefined;
});

function places() {
  const root = scratchDir("inf-own-file-");
  const at = (...names: string[]) => {
    const dir = join(root, ...names);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "story.json"), "{}");
    return dir;
  };
  const copy = at("copies", "mine");
  const temp = at("tasks", "mine", "temp");
  const evidence = at("tasks", "mine", "evidence");
  const shared = at("shared");
  const other = at("tasks", "other", "temp");
  const beside = at("tasks", "mine", "temp-2");
  at("copies", "mine", "sub");
  symlinkSync(join(shared, "story.json"), join(temp, "linked.json"));
  symlinkSync(other, join(copy, "linked"));
  symlinkSync(temp, join(root, "short"));
  return {
    copy,
    folders: [copy, temp, evidence, join(root, "tasks", "mine", "never-made")],
    own: [
      "story.json",
      "./sub/../story.json",
      join("sub", "story.json"),
      join(copy, "story.json"),
      join(temp, "story.json"),
      join(evidence, "story.json"),
      join(root, "short", "story.json"),
    ],
    outside: [
      join(shared, "story.json"),
      join(other, "story.json"),
      join(beside, "story.json"),
      join(temp, "linked.json"),
      join(copy, "linked", "story.json"),
      join("linked", "story.json"),
      "../../shared/story.json",
      `${temp}/../../other/temp/story.json`,
    ],
  };
}

it("reads what it publishes from the task's own folders and working copy alone, in every form", async () => {
  const at = places();
  const specs = CREWMATE_TOOLS.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters: parameters as unknown as JsonSchema,
  }));
  const reading: Record<string, number> = {};
  for (const [command, verb] of PUBLISHING) {
    const run = async (argv: string[], folders?: readonly string[]) => {
      let called = false;
      let said = "";
      const cli = appToolAxi(
        command,
        specs,
        "9.9.9-test",
        async () => ({
          call: async () => {
            called = true;
            return { kind: "answer", answer: { text: "ran" } };
          },
        }),
        at.copy,
        CREW_COMMAND_TABLE,
        folders,
      );
      await runTaskAxiCli(cli, [verb, ...argv], {
        write: (text: string) => {
          said += text;
        },
      });
      return { called, said };
    };
    const flags = appToolAxi(command, specs, "9.9.9-test", async () => {
      throw new Error("read only");
    }).commands[verb]?.flags;
    const forms = Object.keys(flags ?? {}).flatMap((flag) =>
      ["", "@"].map((mark) => (path: string) => [flag, `${mark}${path}`]),
    );
    for (const form of forms) {
      const unread = async (path: string) =>
        (await run(form(path), at.folders)).said.includes("Cannot read");
      // `--x-file @path` names a file called `@path`, so it reads none of the paths below.
      if (!(await unread("missing.json")) || (await unread("story.json"))) continue;
      reading[verb] = (reading[verb] ?? 0) + 1;
      for (const path of at.own) {
        const { said } = await run(form(path), at.folders);
        expect(said, `${verb} ${form(path)}`).not.toMatch(/Cannot read|outside this task/);
      }
      for (const [path, folders] of [
        ...at.outside.map((path) => [path, at.folders] as const),
        [join(at.copy, "story.json"), undefined] as const,
      ]) {
        const { said, called } = await run(form(path), folders);
        expect(said, `${verb} ${form(path)}`).toContain("outside this task's own folders");
        expect(called).toBe(false);
      }
    }
  }
  // Each command was seen to read a file in several forms: `--input` bare and with @, and more.
  for (const [, verb] of PUBLISHING) expect(reading[verb], verb).toBeGreaterThanOrEqual(4);
});
