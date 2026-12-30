import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { TURN_SLICE_MS } from "../turnParts";
import { createCrewmateResourceLoader } from "./piResourceLoader";
import { buildCrewmateSystemPrompt } from "./piResources";

const parsing = vi.hoisted(() => ({ noted: (_dir: string) => {} }));

// Pi's own loader, each skill folder it parses noted.
vi.mock("@earendil-works/pi-coding-agent", async (original) => {
  const pi = await original<typeof import("@earendil-works/pi-coding-agent")>();
  return {
    ...pi,
    loadSkillsFromDir: (from: Parameters<typeof pi.loadSkillsFromDir>[0]) => {
      parsing.noted(from.dir);
      return pi.loadSkillsFromDir(from);
    },
  };
});

it("serves only the supplied prompt and live appended instructions, with a private empty runtime, when it has no working copy", async () => {
  let appended: string | undefined = "captain's first instruction";
  const first = createCrewmateResourceLoader("base prompt", () => appended);
  const second = createCrewmateResourceLoader();
  expect(first.getSystemPrompt()).toBe("base prompt");
  expect(second.getSystemPrompt()).toBe(buildCrewmateSystemPrompt());
  expect(first.getAppendSystemPrompt()).toEqual(["captain's first instruction"]);
  appended = "captain's new instruction";
  await first.reload();
  expect(first.getAppendSystemPrompt()).toEqual([appended]);
  appended = undefined;
  expect(first.getAppendSystemPrompt()).toEqual([]);
  expect(first.getExtensions()).toMatchObject({ extensions: [], errors: [] });
  expect(first.getExtensions().runtime).not.toBe(second.getExtensions().runtime);
  expect(first.getAgentsFiles()).toEqual({ agentsFiles: [] });
  for (const resources of [first.getSkills(), first.getPrompts(), first.getThemes()]) {
    expect(resources.diagnostics).toEqual([]);
  }
  expect(first.getSkills().skills).toEqual([]);
  expect(first.getPrompts().prompts).toEqual([]);
  expect(first.getThemes().themes).toEqual([]);
});

it("serves a working copy's instruction file and skills as they stand at each reload", async () => {
  const cwd = scratchDir("infinitary-loader-project-");
  const loader = createCrewmateResourceLoader("base prompt", undefined, { cwd });
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({ agentsFiles: [] });
  expect(loader.getSkills()).toEqual({ skills: [], diagnostics: [] });
  writeFileSync(join(cwd, "CLAUDE.md"), "Count rivets alone.\n");
  mkdirSync(join(cwd, ".claude", "skills", "rivets"), { recursive: true });
  writeFileSync(
    join(cwd, ".claude", "skills", "rivets", "SKILL.md"),
    "---\nname: rivets\ndescription: How rivets are counted.\n---\nCount them.\n",
  );
  // Nothing is read until Pi asks the loader to reload.
  expect(loader.getAgentsFiles()).toEqual({ agentsFiles: [] });
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({
    agentsFiles: [{ path: "CLAUDE.md", content: "Count rivets alone.\n" }],
  });
  expect(loader.getSkills().skills.map((skill) => skill.name)).toEqual(["rivets"]);
  writeFileSync(join(cwd, "AGENTS.md"), "﻿Count rivets in pairs.\n");
  await loader.reload();
  expect(loader.getAgentsFiles()).toEqual({
    agentsFiles: [{ path: "AGENTS.md", content: "Count rivets in pairs.\n" }],
  });
});

/**
 * The skill folders Pi parses during `work`, by the turn of the event loop
 * each ran in. Each folder costs more than one slice (`TURN_SLICE_MS`) on a
 * clock that moves only then, so they fall into the same turns on every
 * computer; turns that only wait are left out.
 */
async function parsedByTurn(work: () => Promise<unknown>): Promise<string[][]> {
  let clock = 0;
  const looks = vi.spyOn(performance, "now").mockImplementation(() => clock);
  const turns = new Map<number, string[]>();
  let turn = 0;
  let next = setImmediate(function count() {
    turn += 1;
    next = setImmediate(count);
  });
  parsing.noted = (dir) => {
    clock += TURN_SLICE_MS + 1;
    turns.set(turn, [...(turns.get(turn) ?? []), dir]);
  };
  try {
    await work();
    return [...turns.values()];
  } finally {
    parsing.noted = () => {};
    clearImmediate(next);
    looks.mockRestore();
  }
}

// Intent: #3501. Pi parses a skill folder on the main thread, and a person's
// plugins can hold hundreds, so clicks and keys get a turn between folders;
// the order and which of two skills with one name is served do not move.
it("parses one of a person's skills in a turn, and serves them in order, the first of a shared name", async () => {
  const cwd = scratchDir("infinitary-loader-personal-");
  const folder = (place: string, name: string) => {
    const dir = join(cwd, place, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Counts.\n---\nCount.\n`);
    return { name, dir };
  };
  const counting = folder("home", "counting");
  const welding = folder("home", "welding");
  const pluginWelding = folder("plugin", "welding");
  const scanning = folder("plugin", "scanning");
  const runbookScanning = folder("runbooks", "scanning");
  const lessons = folder("runbooks", "lessons");
  const loader = createCrewmateResourceLoader("base prompt", undefined, {
    cwd,
    personal: {
      skills: [counting, welding],
      plugins: [
        {
          id: "scans@market",
          name: "scans",
          root: join(cwd, "plugin"),
          skills: [pluginWelding, scanning],
        },
      ],
      digests: { instructions: null, skills: null },
    },
    runbookSkills: [runbookScanning, lessons],
  });
  expect(await parsedByTurn(() => loader.reload())).toEqual([
    [counting.dir],
    [welding.dir],
    [pluginWelding.dir],
    [scanning.dir],
    [runbookScanning.dir],
    [lessons.dir],
  ]);
  expect(loader.getSkills().skills.map((skill) => skill.filePath)).toEqual(
    [counting, welding, scanning, lessons].map(({ dir }) => join(dir, "SKILL.md")),
  );
});
