import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkDraft,
  type Outcome,
  renderBugWelcome,
  renderResult,
} from "../scripts/intake/draft-check.mjs";
import { readTellsSetting, SETTING_FILE } from "../scripts/intake/sending.mjs";
import { readResult, resultRun, tellResult } from "../scripts/intake/tell-result.mjs";
import {
  body,
  CREWMATE,
  FILED,
  fakeGitHub,
  HOUR,
  type Issue,
  iso,
  project,
  untouched,
} from "./helpers/intakeGitHub";

/**
 * What the crew's test of an outside bug found, told by GitHub with no model (docs/outside-intake.md,
 * "Told on GitHub"), from the approved plan's words: it takes the issue, the outcome, the versions,
 * the systems and the steps tried and refuses anything else, counts only from an account that can
 * write, posts the page's fixed reply once and applies its mark, and a setting read on main turns it off.
 */

const firstReply = (): Issue => ({
  ...untouched(["needs triage", "needs reproduce", "bug"]),
  comments: [
    {
      login: "maintainer-1",
      type: "User",
      body: body("The maintainer's crew read it and will reply here when it knows more."),
      at: FILED + HOUR,
    },
  ],
});
const INPUTS = {
  "reproduced-not-taken": { versions: "v0.8.25" },
  "reproduced-taken": { versions: "v0.8.24, main at 897d35e78c47", systems: "macOS, Windows" },
  "not-reproduced": {
    versions: "v0.8.25",
    systems: "Linux",
    steps: "Open the task list\nDrop a task on another project",
  },
} satisfies Record<Outcome, Record<string, string>>;
const OUTCOMES = Object.keys(INPUTS) as Outcome[];

function tell(
  issue: Issue,
  inputs: Record<string, string>,
  { starters = ["maintainer-1"], on = true, missing = "" } = {},
) {
  const api = fakeGitHub(issue, { now: () => FILED + 3 * HOUR });
  const gh = {
    ...api.gh,
    read: async (path: string) => {
      if (missing && path.endsWith(missing))
        throw Object.assign(new Error("Not Found"), { status: 404 });
      return api.gh.read(path);
    },
  };
  const told = tellResult({
    github: api.github,
    gh,
    ...project,
    inputs: { issue: "412", ...inputs },
    starters,
    canWrite: async (login) => login === "maintainer-1",
    mainSetting: async () => on,
    pause: async () => {},
  });
  return told.then((result) => ({ ...result, writes: api.writes }));
}

describe("telling a reporter what the test found", () => {
  it.each([
    ["reproduced-not-taken", "pr-welcome"],
    ["reproduced-taken", "accepted"],
    ["not-reproduced", "waiting on author"],
  ] as const)("posts the page's reply for %s and applies its mark", async (outcome, label) => {
    const issue = firstReply();
    expect(await tell(issue, { outcome, ...INPUTS[outcome] })).toMatchObject({ told: true });
    expect(issue.comments).toHaveLength(2);
    expect(issue.labels).toContain(label);
    expect(issue.labels).not.toContain("needs triage");
    expect(issue.state).toBe("open");
  });

  it("says where it ran and what it tried, and nothing a start could add", async () => {
    const said = async (outcome: Outcome) => {
      const issue = firstReply();
      await tell(issue, { outcome, ...INPUTS[outcome] });
      return issue.comments[1]!.body;
    };
    expect(await said("reproduced-not-taken")).toBe(
      renderBugWelcome({ author: "octo-reporter", reproducedOn: "v0.8.25" }),
    );
    expect(await said("reproduced-taken")).toBe(
      `${CREWMATE}\n\nThank you, @octo-reporter, for this report. The maintainer's crew reproduced it on v0.8.24 and main at 897d35e78c47, on macOS and Windows. A fix is under way. This issue stays open, and the crew will reply here when it knows more.\n\n<!-- infinitary-triage v1 disposition=accepted -->`,
    );
    expect(await said("not-reproduced")).toBe(
      `${CREWMATE}\n\nThank you, @octo-reporter, for this report. The maintainer's crew could not reproduce it on v0.8.25, on Linux. The crew tried:\n\n- Open the task list\n- Drop a task on another project\n\nWhat do you do just before it happens, and what do you see then? Please also name your version and system, and anything in your setup these steps leave out. If it no longer happens, say so here.\n\n<!-- infinitary-triage v1 disposition=needs-info -->`,
    );
  });

  it.each(OUTCOMES)("writes a %s reply to a person on Discord that the check passes", (outcome) => {
    const draft = renderResult({
      outcome,
      author: null,
      on: "v0.8.25",
      steps: outcome === "not-reproduced" ? ["Open the task list"] : [],
    });
    expect(draft).not.toContain("@");
    const reproduced = outcome === "reproduced-not-taken" ? { reproducedOn: "v0.8.25" } : {};
    expect(
      checkDraft({
        draft,
        fromDiscord: true,
        itemKind: "issue",
        bug: true,
        labels: ["needs triage"],
        ...reproduced,
      }).problems,
    ).toEqual([]);
  });

  it.each([
    ["an account that cannot write", {}, { starters: ["maintainer-1", "octo-reporter"] }],
    ["a start by a workflow's bot", {}, { starters: ["github-actions[bot]"] }],
    ["a start nobody is named for", {}, { starters: [undefined as unknown as string] }],
    ["the setting off on main", {}, { on: false }],
    ["a version this project never had", {}, { missing: "/git/ref/tags/v0.8.25" }],
    ["an input the page does not name", { note: "Hello" }, {}],
    ["an issue that is not a number", { issue: "412 and 413" }, {}],
    ["an outcome the page does not name", { outcome: "fixed" }, {}],
    ["an outcome named like an object's own part", { outcome: "constructor" }, {}],
    ["no version", { versions: "" }, {}],
    ["words in place of a version", { versions: "the newest one" }, {}],
    ["words in place of a system", { systems: "macOS, my laptop" }, {}],
    ["steps with a bug that reproduced", { steps: "Open the app" }, {}],
  ])("posts nothing for %s", async (_name, inputs, options) => {
    const issue = firstReply();
    const answer = await tell(
      issue,
      { outcome: "reproduced-not-taken", versions: "v0.8.25", ...inputs },
      options,
    );
    expect(answer).toMatchObject({ told: false, writes: [] });
    expect(answer.why).toBeTruthy();
  });

  it("takes plain steps and refuses any that link, mention, mark up or name a place", () => {
    const steps = (text: string) => () =>
      readResult({ issue: "412", outcome: "not-reproduced", versions: "main", steps: text });
    expect(steps("Quit, then open it again (twice)\n\n Drag a task's row. ")().steps).toEqual([
      "Quit, then open it again (twice)",
      "Drag a task's row.",
    ]);
    for (const bad of [
      "",
      "Ask @octocat",
      "See https://example.com",
      "See www.example.com",
      "Like #12",
      "As in INF-12 before",
      "Like GH-12 did",
      "Run `rm`",
      "**Open** it",
      "<b>Open</b> it",
      "Open [this](x)",
      "Open /Users/someone/notes",
      "1. Open it",
      `Open ${"it ".repeat(80)}`,
      Array.from({ length: 9 }, () => "Open it").join("\n"),
    ])
      expect(steps(bad), bad).toThrow();
  });

  it("reads the setting in the exact words the file holds", () => {
    const file = readFileSync(join(process.cwd(), SETTING_FILE), "utf8");
    expect(readTellsSetting(file)).toBe(true);
    const line = "export const GITHUB_TELLS_RESULTS = true;";
    expect(readTellsSetting(file.replace(line, line.replace("true", "false")))).toBe(false);
    expect(readTellsSetting(file.replace(line, `// ${line}`))).toBe(false);
    expect(readTellsSetting("")).toBe(false);
  });
});

describe("the workflow's run", () => {
  const run = async (actors: [string, string], main: string) => {
    const issue = firstReply();
    const api = fakeGitHub(issue);
    const said: string[] = [];
    const saved = { fetch: globalThis.fetch, actor: process.env.GITHUB_TRIGGERING_ACTOR };
    process.env.GITHUB_TRIGGERING_ACTOR = actors[1];
    // GitHub as the run's own reader reaches it, answering from the issue in memory.
    globalThis.fetch = (async (url: string | URL | Request) => {
      const path = String(url);
      const answer = path.includes("/contents/")
        ? { content: Buffer.from(main).toString("base64") }
        : path.includes("/comments")
          ? await api.gh.readAll(path)
          : await api.gh.read(path);
      return new Response(JSON.stringify(answer), { headers: { date: iso(FILED + HOUR) } });
    }) as typeof fetch;
    try {
      await resultRun({
        github: api.github,
        context: { repo: project, actor: actors[0] },
        core: {
          notice: (line: string) => said.push(`passed ${line}`),
          setFailed: (line: string) => said.push(`failed ${line}`),
        },
        inputs: { issue: "412", outcome: "reproduced-not-taken", versions: "v0.8.25" },
      });
    } finally {
      globalThis.fetch = saved.fetch;
      if (saved.actor === undefined) delete process.env.GITHUB_TRIGGERING_ACTOR;
      else process.env.GITHUB_TRIGGERING_ACTOR = saved.actor;
    }
    return { said, writes: api.writes };
  };
  const ON = "export const GITHUB_TELLS_RESULTS = true;\n";

  it("passes once the reply is out, and fails with the reason when it is left to a round", async () => {
    expect((await run(["maintainer-1", "maintainer-1"], ON)).said).toEqual(["passed #412: told"]);
    for (const [actors, main, why] of [
      [["maintainer-1", "octo-reporter"], ON, "octo-reporter cannot write"],
      [["maintainer-1", "maintainer-1"], ON.replace("true", "false"), "is off on main"],
    ] as const) {
      const { said, writes } = await run([...actors], main);
      expect(said).toEqual([expect.stringMatching(/^failed #412: left to the crew/)]);
      expect(said[0]).toContain(why);
      expect(writes).toEqual([]);
    }
  });
});
