import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HeldHelpers, type HeldHelpersOptions } from "./heldHelpers";

/**
 * Outside issue #2867: once on each computer after the update, the helpers
 * Claude Code still holds for the tasks in the record are copied into it.
 */

const RIVETS = "5b0c7a52-3d4e-4f60-8a71-92b3c4d5e6f7";
const HULL = "0c1d2e3f-4a5b-4c6d-8e7f-a0b1c2d3e4f5";
const OWN = "1d2e3f4a-5b6c-4d7e-9f8a-b1c2d3e4f5a6";

/** A Claude folder with sessions of two tasks and one of the person's own, and a record without helpers. */
function held(over: Partial<HeldHelpersOptions> = {}) {
  const root = scratchDir("infinitary-held-helpers-");
  const claude = join(root, ".claude");
  const sessionsOf = (task: string) => join(root, "crewmates", task, "sessions");
  for (const [session, project] of [
    [RIVETS, "-work-rivets"],
    [HULL, "-work-hull"],
    [OWN, "-home-own"],
  ] as const) {
    const dir = join(claude, "projects", project);
    mkdirSync(join(dir, session, "subagents", "model-calls"), { recursive: true });
    writeFileSync(join(dir, `${session}.jsonl`), `{"sessionId":"${session}"}\n`);
    const helpers = join(dir, session, "subagents");
    writeFileSync(join(helpers, "agent-a1.jsonl"), `{"agentId":"a1","sessionId":"${session}"}\n`);
    writeFileSync(join(helpers, "agent-a1.meta.json"), '{"agentType":"general-purpose"}');
    writeFileSync(join(helpers, "model-calls", "calls.jsonl"), "{}\n");
  }
  for (const [task, session] of [
    ["rivets", RIVETS],
    ["hull", HULL],
  ] as const) {
    mkdirSync(sessionsOf(task), { recursive: true });
    writeFileSync(join(sessionsOf(task), `${session}.jsonl`), `{"sessionId":"${session}"}\n`);
  }
  let done = false;
  const copied: string[] = [];
  const log: string[] = [];
  const pass = () =>
    new HeldHelpers({
      tasks: () => ["rivets", "hull", "no-record"],
      sessionsOf,
      claudeDirs: () => [claude, join(root, "no-such-folder")],
      done: () => done,
      finished: () => {
        done = true;
      },
      copied: (task) => copied.push(task),
      log: (line) => log.push(line),
      ...over,
    });
  const kept = (task: string, session: string) =>
    join(sessionsOf(task), session, "subagents", "agent-a1.jsonl");
  return { root, claude, sessionsOf, pass, kept, copied, log, done: () => done };
}

it("copies what Claude Code holds for the tasks in the record once, and nothing of the person's own", async () => {
  const w = held();
  await w.pass().run();
  expect(readFileSync(w.kept("rivets", RIVETS), "utf8")).toBe(
    `{"agentId":"a1","sessionId":"${RIVETS}"}\n`,
  );
  expect(readdirSync(join(w.sessionsOf("hull"), HULL, "subagents")).sort()).toEqual([
    "agent-a1.jsonl",
    "agent-a1.meta.json",
  ]);
  for (const task of ["rivets", "hull"])
    expect(readdirSync(w.sessionsOf(task)).some((name) => name.startsWith(OWN))).toBe(false);
  expect(existsSync(join(w.root, "crewmates", "no-record"))).toBe(false);
  expect(w.copied).toEqual(["rivets", "hull"]);
  expect(w.done()).toBe(true);

  writeFileSync(
    join(w.claude, "projects", "-work-hull", HULL, "subagents", "agent-a2.jsonl"),
    "{}\n",
  );
  await w.pass().run();
  expect(readdirSync(join(w.sessionsOf("hull"), HULL, "subagents"))).not.toContain(
    "agent-a2.jsonl",
  );
});

it("goes on past a task it could not copy, and runs again at the next start", async () => {
  let refuse = true;
  const w = held({
    inTurn: async (task, work) => {
      if (refuse && task === "rivets") throw new Error("the disk is full");
      await work();
    },
  });
  await w.pass().run();
  expect(existsSync(w.kept("rivets", RIVETS))).toBe(false);
  expect(existsSync(w.kept("hull", HULL))).toBe(true);
  expect(w.log).toEqual(["could not keep the helpers of rivets: the disk is full"]);
  expect(w.done()).toBe(false);
  refuse = false;
  await w.pass().run();
  expect(existsSync(w.kept("rivets", RIVETS))).toBe(true);
  expect(w.done()).toBe(true);
});

// Windows holds a file with no permission bits to take away.
it.skipIf(process.platform === "win32")(
  "copies a task's other sessions when one file cannot be read, and that one once it can",
  async () => {
    const w = held();
    // Read before the task's other session, by its name.
    const earlier = "0a1b2c3d-4e5f-4a6b-8c7d-e8f9a0b1c2d3";
    const project = join(w.claude, "projects", "-work-rivets");
    const locked = join(project, earlier, "subagents", "agent-a1.jsonl");
    mkdirSync(join(project, earlier, "subagents"), { recursive: true });
    writeFileSync(join(project, `${earlier}.jsonl`), "{}\n");
    writeFileSync(locked, '{"agentId":"a1"}\n', { mode: 0o000 });
    writeFileSync(join(w.sessionsOf("rivets"), `${earlier}.jsonl`), "{}\n");

    await w.pass().run();
    expect(existsSync(w.kept("rivets", earlier))).toBe(false);
    expect(existsSync(w.kept("rivets", RIVETS))).toBe(true);
    expect(w.copied).toEqual(["rivets", "hull"]);
    expect(w.done()).toBe(false);

    chmodSync(locked, 0o600);
    await w.pass().run();
    expect(readFileSync(w.kept("rivets", earlier), "utf8")).toBe('{"agentId":"a1"}\n');
    expect(w.done()).toBe(true);
  },
);

it.skipIf(process.platform === "win32")(
  "copies what the other folders hold when one cannot be read, and looks in it again at the next start",
  async () => {
    const w = held();
    const locked = join(w.claude, "projects", "-work-hull");
    chmodSync(locked, 0o000);
    const pass = w.pass();
    try {
      await pass.run();
      expect(existsSync(w.kept("rivets", RIVETS))).toBe(true);
      expect(w.done()).toBe(false);
      // Asked for each task after the pass, it does not list the folders again.
      for (const task of ["rivets", "hull"]) expect(await pass.keep(task)).toBe(false);
      expect(w.log).toEqual([expect.stringContaining(`could not look for helpers in ${locked}`)]);
    } finally {
      chmodSync(locked, 0o700);
    }
    await w.pass().run();
    expect(existsSync(w.kept("hull", HULL))).toBe(true);
    expect(w.done()).toBe(true);
  },
);
