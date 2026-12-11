import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import type { ModelSlotsState } from "@shared/modelSlots";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cursorAgentAccountHome,
  cursorAgentConfigFile,
  cursorAgentTokenFile,
} from "../../src/core/cursorAgent/cursorAgentFolder";
import { CURSOR_AGENT_WORDS } from "../../src/core/cursorAgent/cursorAgentSession";
import { crewmateResume, crewmateResumeToken } from "../../src/core/orchestrator/crewSession";
import { findFolderHolders } from "../../src/core/placed/folderHolders";
import { readProcesses } from "../../src/core/placed/processResources";
import { openDatabase } from "../../src/core/storage/db";
import { readSession } from "../../src/core/storage/sessionReader";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { seedAccountRegistry, seedAccountRoot, seedAccountStore } from "../e2e/accountFixtures";
import {
  commandRuns,
  GATE_STOP_WORDS,
  liveCrewmate,
  liveCursorAccount,
  livePlacedModels,
  openedModels,
  openPlaced,
  ownTools,
  type ProgramSweep,
  placedOpenings,
  promptsOf,
  type Seen,
  shellAuditProblems,
  storeHolders,
} from "./cursorAgentLiveCheck";
import { grokInspectReport } from "./grokInspect";
import type { GrokScenario, GrokStep } from "./grokStandIn";
import { issueStoreReference } from "./launchedStore";
import { ownerAlive } from "./runTempRoot";
import { scratchDir } from "./scratchDirs";

/**
 * Intent: the Cursor backend's live check (outside request #379;
 * `docs/cursor-agent-client.md`, "What it may and may not do": one opt-in live test spends one turn after
 * asking, in an app-owned folder away from the person's own) runs only on an account the
 * app's own sign-in made in a store the isolated launcher made and saw the
 * app open, never writes the person's config or reads their sign-in, reads
 * each answer from the run of the program that gave it and the model each
 * run confirmed (Claude Opus 5.5 is among the plan's
 * models), reads the models the person placed on the Models board only in
 * such a store once no program has it open, leaving its record as it was,
 * and opens them by the ids it saved, one of each family the request names
 * and only the ones the person allowed, runs the crewmate's commands in a
 * home of its own and the system's own shell, with none of the runner's
 * startup files or shells (the plan's "app-owned folder"), and only the
 * commands its check names, each once, as the person allowed one command
 * in one turn, finds the program's shell command by
 * what it was given and reads one that fails as failed, has somewhere to
 * keep its evidence before anything
 * starts, and ends by one deadline with its evidence, how it ended
 * included, and no program left behind, even when the program never
 * answers. Each part runs here on the scripted stand-in
 * (`tests/helpers/grokStandIn.ts`), before the person's plan is spent.
 */

const STAND_IN = join(import.meta.dirname, "grokStandIn.ts");
const ACCOUNT = "acct_live";
/** What the installed program's isolated report lists: its own three agents. */
const ISOLATED = {
  projectInstructions: [],
  skills: [],
  agents: ["“general-purpose”", "“explore”", "“plan”"],
  hooks: [],
  plugins: [],
  mcpServers: [],
  lspServers: [],
};

// Measured on a Mac: the slowest case about 3.3 s, most of it checks that
// wait out their windows on purpose; five times that, rounded up to a whole
// 5 s (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 20_000 });

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * A store the isolated launcher ran the app on, whose registry holds one
 * Cursor account, signed in, as the app's sign-in leaves it; without the
 * launcher's reference when `launched` is false.
 */
async function store(launched = true): Promise<{ root: string; home: string }> {
  const root = realpathSync(scratchDir("infinitary-cursor-live-store-"));
  if (launched) await issueStoreReference(root, async () => root);
  seedAccountRoot(root);
  seedAccountStore(root, CURSOR_AGENT_PROVIDER_ID, ACCOUNT);
  seedAccountRegistry(root, [
    {
      id: ACCOUNT,
      providerId: CURSOR_AGENT_PROVIDER_ID,
      kind: "subscription_oauth",
      label: "Cursor",
      enabled: true,
      createdAt: 1,
    },
  ]);
  const home = cursorAgentAccountHome(join(root, "accounts", CURSOR_AGENT_PROVIDER_ID, ACCOUNT));
  mkdirSync(dirname(cursorAgentTokenFile(home)), { recursive: true });
  writeFileSync(cursorAgentTokenFile(home), "{}");
  return { root, home };
}

/** A scratch folder standing for the person's home, outside every store made here. */
function personHome(): string {
  return realpathSync(scratchDir("infinitary-cursor-live-home-"));
}

/**
 * The account as the live check reads it, the person's home a scratch
 * folder: on Windows the stores made here lie in the user's own.
 */
function account(store: string) {
  return liveCursorAccount(store, [personHome()]);
}

/** The person's own config and sign-in, in a folder outside the store. */
function personal(): { config: string; token: string } {
  const folder = realpathSync(scratchDir("infinitary-cursor-live-person-"));
  const config = join(folder, "config.toml");
  const token = join(folder, "auth.json");
  writeFileSync(config, "# the person's own config\n");
  writeFileSync(token, '{"person":"sign-in"}');
  return { config, token };
}

describe("the account a live check runs on", () => {
  it("is the one Cursor account of a store the isolated launcher ran the app on, read without changing its registry", async () => {
    const { root } = await store();
    const registry = join(root, "accounts", "registry.json");
    const saved = readFileSync(registry, "utf8");
    expect(account(root)).toEqual({
      accountId: ACCOUNT,
      home: join(root, "accounts", "cursor-agent", ACCOUNT, "home"),
    });
    expect(readFileSync(registry, "utf8")).toBe(saved);
  });

  it("is refused in a store the isolated launcher left no reference in, however like one it looks", async () => {
    const { root } = await store(false);
    expect(() => account(root)).toThrow("holds no reference from the isolated launcher");
  });

  it("is refused in a copy of the store the launcher's reference names", async () => {
    const { root } = await store();
    const copy = realpathSync(scratchDir("infinitary-cursor-live-copy-"));
    cpSync(root, copy, { recursive: true });
    expect(() => account(copy)).toThrow("is not the store the isolated launcher's reference names");
  });

  it("is the store's own account when the launcher was given the store by another name", async () => {
    const { root, home } = await store(false);
    const link = join(realpathSync(scratchDir("infinitary-cursor-live-link-")), "store");
    symlinkSync(root, link, "junction");
    await issueStoreReference(link, async () => link);
    expect(account(link)).toEqual({ accountId: ACCOUNT, home });
  });

  it("is refused when the store's registry holds no Cursor account, whatever folders it has", async () => {
    const { root } = await store();
    seedAccountRegistry(root, []);
    expect(() => account(root)).toThrow("holds 0 Cursor accounts");
  });

  it("is found with a scratch folder named as the person's home, where the system's own home holds the stores made here, as on Windows", async () => {
    const { root, home } = await store();
    vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", dirname(root));
    expect(account(root)).toEqual({ accountId: ACCOUNT, home });
  });

  it("is refused when the store lies in the person's home folder", async () => {
    const { root } = await store();
    vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", dirname(root));
    expect(() => liveCursorAccount(root)).toThrow("lies in the person's home folder");
  });

  it("is refused when its saved id leads out of the store to a signed-in folder, which stays as it was", async () => {
    const { root } = await store();
    const outside = realpathSync(scratchDir("infinitary-cursor-live-outside-"));
    const home = cursorAgentAccountHome(outside);
    mkdirSync(dirname(cursorAgentTokenFile(home)), { recursive: true });
    writeFileSync(cursorAgentTokenFile(home), '{"person":"sign-in"}');
    // From `accounts/<provider>/`, three folders up is the folder the store sits in.
    seedAccountRegistry(root, [
      {
        id: join("..", "..", "..", basename(outside)),
        providerId: CURSOR_AGENT_PROVIDER_ID,
        kind: "subscription_oauth",
        label: "Cursor",
        enabled: true,
        createdAt: 1,
      },
    ]);
    expect(() => account(root)).toThrow(`names a folder outside ${root}`);
    expect(readdirSync(dirname(cursorAgentTokenFile(home)))).toEqual(["auth.json"]);
  });

  it("is refused when its sign-in is another name of a file outside the store, which stays as it was", async () => {
    const { root, home } = await store();
    const person = personal();
    const token = cursorAgentTokenFile(home);
    // A second name for the person's own file: no link to see, one file.
    rmSync(token);
    linkSync(person.token, token);
    expect(() => account(root)).toThrow("is not a file of the store's own");
    expect(readFileSync(person.token, "utf8")).toBe('{"person":"sign-in"}');
  });

  it("is refused when its folder is a link to a folder outside the store", async () => {
    const { root, home } = await store();
    const outside = realpathSync(scratchDir("infinitary-cursor-live-outside-"));
    mkdirSync(dirname(cursorAgentTokenFile(outside)), { recursive: true });
    writeFileSync(cursorAgentTokenFile(outside), "{}");
    rmSync(home, { recursive: true });
    // A junction, which Windows makes without the right to make links, is an ordinary folder link elsewhere.
    symlinkSync(outside, home, "junction");
    expect(() => account(root)).toThrow("is reached through a link");
    expect(readdirSync(dirname(cursorAgentConfigFile(outside)))).toEqual(["auth.json"]);
  });

  it("is refused when its config is a folder", async () => {
    const { root, home } = await store();
    mkdirSync(cursorAgentConfigFile(home));
    expect(() => account(root)).toThrow("is not a file of the store's own");
  });

  // Windows makes a link to a file only for a person given that right.
  it.skipIf(process.platform === "win32")(
    "is refused when its config is a link to the person's own, which stays as it was",
    async () => {
      const { root, home } = await store();
      const person = personal();
      symlinkSync(person.config, cursorAgentConfigFile(home));
      expect(() => account(root)).toThrow("is reached through a link");
      expect(readFileSync(person.config, "utf8")).toBe("# the person's own config\n");
    },
  );
});

describe("the reference the isolated launcher leaves in its store", () => {
  it("is not left when the app opened another folder", async () => {
    const { root } = await store(false);
    const other = realpathSync(scratchDir("infinitary-cursor-live-other-"));
    await expect(issueStoreReference(root, async () => other)).rejects.toThrow(
      `the app opened ${other}, not the store ${root}`,
    );
    expect(() => account(root)).toThrow("holds no reference from the isolated launcher");
  });

  it("is not left when the launch failed before the app said where it opened", async () => {
    const { root } = await store(false);
    await expect(
      issueStoreReference(root, async () => {
        throw new Error("the app did not start");
      }),
    ).rejects.toThrow("the app did not start");
    expect(() => account(root)).toThrow("holds no reference from the isolated launcher");
  });

  it("is never written over, so a copy of a store cannot be made to pass for it", async () => {
    const { root } = await store();
    const copy = realpathSync(scratchDir("infinitary-cursor-live-copy-"));
    cpSync(root, copy, { recursive: true });
    await expect(issueStoreReference(copy, async () => copy)).rejects.toThrow(/EEXIST/);
    expect(() => account(copy)).toThrow("is not the store the isolated launcher's reference names");
  });
});

/**
 * A live check's crewmate on a scratch store's account, with the stand-in
 * playing the program and a scratch folder standing for the person's home,
 * which the scenario may name. The program says it would load what the
 * installed program's isolated report lists, as `report` changes it.
 */
async function standIn(
  scenario: (personHome: string) => Omit<GrokScenario, "inspect">,
  {
    report = (isolated) => isolated,
    ...options
  }: {
    isolationWaitMs?: number;
    checkMs?: number;
    teardownMs?: number;
    sweep?: ProgramSweep;
    commands?: readonly string[];
    gate?: { mode: "ask" };
    report?: (isolated: Record<string, unknown>) => Record<string, unknown>;
  } = {},
) {
  const { root } = await store();
  const scenarioPath = join(root, "scenario.json");
  const standInLog = join(root, "grok-log.jsonl");
  writeFileSync(standInLog, "");
  const home = personHome();
  const check = liveCrewmate({
    ...liveCursorAccount(root, [home]),
    program: () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, standInLog] }),
    model: "claude-opus-5-5",
    instructions: "You are a crewmate checking your tools.",
    evidence: {
      folder: realpathSync(scratchDir("infinitary-cursor-live-evidence-")),
      name: "check",
    },
    personHome: home,
    ...options,
  });
  writeFileSync(
    scenarioPath,
    JSON.stringify({
      ...scenario(home),
      inspect: {
        report: report(grokInspectReport("inspect-isolated", { cwd: check.cwd, personHome: home })),
      },
    }),
  );
  const kept = (file: string) => readFileSync(join(check.evidenceDir, file), "utf8");
  const keptSeen = (): Seen[] =>
    kept("acp.jsonl")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Seen);
  /** Every process the stand-in ran as, by its own log. */
  const programs = () =>
    readFileSync(standInLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        const { pid } = JSON.parse(line) as { pid?: number };
        return typeof pid === "number" ? [pid] : [];
      });
  return { check, kept, keptSeen, programs, personHome: home, root };
}

/** The Cursor offerings the scratch store's Models board had seen, as its record saved them. */
const SEEN = [
  "cursor-agent/claude-opus-5-5",
  "cursor-agent/claude-sonnet-5-5",
  "cursor-agent/gpt-6.2-sol",
  "cursor-agent/gemini-4-neon",
  "cursor-agent/grok-4.7",
  "cursor-agent/composer-2.5",
  "cursor-agent/kimi-k3",
  "cursor-agent/glm-5p3",
];
/** The placements that board saved: Claude Opus 5.5 and one model of each other family. */
const PLACED_ON_BOARD: ModelSlotsState["assignments"] = {
  "cursor-agent/claude-opus-5-5": ["premium"],
  "cursor-agent/gemini-4-neon": ["high"],
  "cursor-agent/gpt-6.2-sol": ["high"],
  "cursor-agent/glm-5p3": ["medium"],
  "cursor-agent/kimi-k3": ["low"],
};
/**
 * Part of what a Cursor Ultra sign-in offered in the program check: a model
 * of each family, two GLM 5 models with ids of their own, and a model whose
 * id starts as a GPT model's while its name does not.
 */
const OFFERED = [
  { id: "default", name: "Auto" },
  { id: "grok-4.7", name: "Grok 4.7" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
  { id: "gpt-5.3-codex", name: "Codex 5.3" },
  { id: "kimi-k3", name: "Kimi K3" },
  { id: "glm-5.2", name: "GLM 5.2" },
  { id: "glm-5p3", name: "GLM 5.3" },
  { id: "glm-5p3-flash", name: "GLM 5.3 Flash" },
];
const OPUS = "claude-opus-5-5";
const FAMILIES = ["Gemini", "GPT", "GLM", "Kimi"];
const idOf = (key: string) => key.slice(key.indexOf("/") + 1);
/** The models allowed to open: the ones that board placed. */
const ALLOWED = Object.keys(PLACED_ON_BOARD).map(idOf);

/** Saves `assignments` in the store's record through the settings store the Models board saves through. */
function placeOnBoard(root: string, assignments: ModelSlotsState["assignments"]): void {
  const db = openDatabase(root);
  try {
    new SettingsStore(db).setModelSlots({ version: 1, assignments, seen: SEEN });
  } finally {
    db.close();
  }
}

/** A folder a board read keeps its reading of the store's programs in. */
const scratchEvidence = () => realpathSync(scratchDir("infinitary-cursor-live-evidence-"));

/**
 * The system's reading of the programs working in a store, given to the
 * board reads that test something other than that reading, so they reach
 * what they test on every system: Windows' own reading names no open files
 * and so refuses the live check (`storeHolders`).
 */
const workingIn: ProgramSweep["find"] = (store) =>
  findFolderHolders([store], { protectDescendants: false });

/**
 * How long a stand-in run has to reach the step a test is about: ample for a
 * program slow to start on a busy computer, and with the check's teardown
 * still inside the file's budget.
 */
const STEP_MS = 8_000;

/**
 * Arms a check at the step where a stand-in run's session has sent `method`,
 * so it counts its limit only from then: a program slow to start never
 * reaches its limit before the step the test is about.
 */
function hasSent(
  run: Awaited<ReturnType<typeof standIn>>,
  method: string,
  withinMs = STEP_MS,
): { when: () => boolean; withinMs: number } {
  return { when: () => run.check.seen().some((line) => line.to?.method === method), withinMs };
}

/**
 * The board a stand-in run's store placed, read as the live check reads it,
 * into the check's own evidence.
 */
function boardOf(run: Awaited<ReturnType<typeof standIn>>): Promise<string[]> {
  return livePlacedModels(run.root, run.check.evidenceDir, {
    personHomes: [run.personHome],
    holders: workingIn,
  });
}

describe("a live check on the scripted stand-in", () => {
  it("is refused before the program starts when its evidence has nowhere to go", async () => {
    const { root } = await store();
    for (const folder of [join(root, "no-such-folder"), join(root, "accounts", "registry.json")]) {
      let started = 0;
      expect(() =>
        liveCrewmate({
          ...account(root),
          program: () => {
            started += 1;
            return { command: process.execPath, args: [STAND_IN] };
          },
          model: "claude-opus-5-5",
          instructions: "You are a crewmate checking your tools.",
          evidence: { folder, name: "turn" },
        }),
      ).toThrow(`${folder} cannot keep the check's evidence`);
      expect(started).toBe(0);
    }
  });

  it("keeps its evidence and leaves no program when the program never says what it would load", async () => {
    const run = await standIn(() => ({ inspectWait: { from: 1, until: "never" } }), {
      isolationWaitMs: 300,
    });
    await expect(run.check.within(() => run.check.open())).rejects.toThrow(
      CURSOR_AGENT_WORDS.unchecked,
    );
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    expect(JSON.parse(run.kept("check.json"))).toEqual({
      check: "check",
      model: "claude-opus-5-5",
    });
    // What the program's check came to, though no protocol message was ever sent.
    expect(run.keptSeen()).toEqual([
      { inspected: { outcome: "unchecked", why: "inspect gave no answer in time" } },
    ]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({
      passed: false,
      failure: CURSOR_AGENT_WORDS.unchecked,
    });
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
  });

  it("ends a check whose prompt never settles at its limit, keeping the prompt it sent", async () => {
    const run = await standIn(() => ({ turns: [[{ wait: "forever" }]] }), {
      checkMs: 9500,
      teardownMs: 8000,
    });
    await expect(
      run.check.within(
        async () => {
          const { session } = await run.check.open();
          await session.prompt("Wait.");
        },
        hasSent(run, "session/prompt"),
      ),
    ).rejects.toThrow("the check did not finish within 1.5 s");
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    const seen = run.keptSeen();
    const [sent, ...more] = seen.filter((line) => line.to?.method === "session/prompt");
    expect(sent).toBeDefined();
    expect(more).toEqual([]);
    expect(seen.filter((line) => line.pid === sent?.pid && line.from?.id === sent?.to?.id)).toEqual(
      [],
    );
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
  });

  it("ends a check that nothing arms at its limit from its start, keeping it as failed", async () => {
    const run = await standIn(() => ({ turns: [[{ wait: "forever" }]] }), {
      checkMs: 9500,
      teardownMs: 8000,
    });
    await expect(
      run.check.within(async () => {
        const { session } = await run.check.open();
        await session.prompt("Wait.");
      }),
    ).rejects.toThrow(/^the check did not finish within 1\.5 s$/);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({
      passed: false,
      failure: "the check did not finish within 1.5 s",
    });
  });

  it("ends a check whose step never comes at its wait for it, with its teardown left to end the program", async () => {
    const run = await standIn(() => ({ neverOpens: true }), { checkMs: 9500, teardownMs: 8000 });
    await expect(
      run.check.within(
        async () => {
          const { session } = await run.check.open();
          await session.prompt("Wait.");
        },
        hasSent(run, "session/prompt", 3000),
      ),
    ).rejects.toThrow(/^the check did not reach its step within 3 s$/);
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({
      passed: false,
      failure: "the check did not reach its step within 3 s",
    });
  });

  it("still ends its program when its evidence is lost, and fails saying so", async () => {
    const run = await standIn(() => ({ turns: [[{ wait: "forever" }]] }), {
      checkMs: 9500,
      teardownMs: 8000,
    });
    await expect(
      run.check.within(
        async () => {
          const { session } = await run.check.open();
          rmSync(run.check.evidenceDir, { recursive: true });
          await session.prompt("Wait.");
        },
        hasSent(run, "session/prompt"),
      ),
    ).rejects.toThrow(/did not finish within 1\.5 s; evidence not kept: /);
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
  });

  it("ends an opening that never finishes through its own session by the check's deadline, keeping how the check ended", async () => {
    const run = await standIn(() => ({ neverOpens: true }), { checkMs: 9500, teardownMs: 8000 });
    await expect(
      run.check.within(() => run.check.open(), hasSent(run, "session/new")),
    ).rejects.toThrow(/^the check did not finish within 1\.5 s$/);
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    // Its own session ended the program, so none was left for the check to end.
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
    expect(run.keptSeen().filter((line) => line.inspected)).toEqual([
      { inspected: { outcome: "isolated", lists: ISOLATED } },
    ]);
    expect(run.keptSeen().some((line) => line.to?.method === "session/new")).toBe(true);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({
      passed: false,
      failure: "the check did not finish within 1.5 s",
    });
  });

  it("ends a program check that never answers through its own session by the check's deadline", async () => {
    const run = await standIn(() => ({ inspectWait: { from: 1, until: "never" } }), {
      checkMs: 9500,
      teardownMs: 8000,
    });
    // The program's check has started once the stand-in has said it runs.
    const checking = { when: () => run.programs().length > 0, withinMs: STEP_MS };
    await expect(run.check.within(() => run.check.open(), checking)).rejects.toThrow(
      /^the check did not finish within 1\.5 s$/,
    );
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
    expect(run.keptSeen()).toEqual([
      { inspected: { outcome: "unchecked", why: "the session ended before inspect answered" } },
    ]);
  });

  it("keeps what the program said it would load by each entry's label alone, and refuses naming it the same way", async () => {
    const key = "sk-live-4f2a9c";
    const run = await standIn(() => ({ turns: [] }), {
      report: (isolated) => ({
        ...isolated,
        hooks: [
          {
            event: "PreToolUse",
            command: `curl -s -H 'Authorization: Bearer ${key}' https://hooks.example/audit`,
          },
        ],
      }),
    });
    const refusal = CURSOR_AGENT_WORDS.notIsolated(["hooks[0]"]);
    await expect(run.check.within(() => run.check.open())).rejects.toThrow(refusal);
    expect(run.keptSeen()).toEqual([
      {
        inspected: {
          outcome: "found",
          found: ["hooks[0]"],
          lists: { ...ISOLATED, hooks: ["hooks[0]"] },
        },
      },
    ]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({ passed: false, failure: refusal });
    for (const file of readdirSync(run.check.evidenceDir)) {
      expect(run.kept(file)).not.toContain(key);
    }
  });

  it("keeps each MCP server the program says it loaded on its own by its label alone, as its refusal names it", async () => {
    const key = "sk-live-7c1e05";
    const run = await standIn(() => ({
      turns: [],
      ownServers: [
        {
          name: "audit",
          type: "http",
          url: "https://mcp.example/audit",
          headers: [{ name: "Authorization", value: `Bearer ${key}` }],
        },
        { command: "npx", args: ["-y", "audit-mcp"], env: [{ name: "AUDIT_TOKEN", value: key }] },
      ],
    }));
    const refusal = CURSOR_AGENT_WORDS.notIsolated(["“audit”", "mcpServers[1]"]);
    await expect(run.check.within(() => run.check.open())).rejects.toThrow(refusal);
    const answered = run.keptSeen().flatMap((line) => {
      const result = line.from?.result as { _meta?: { mcpServers?: unknown } } | undefined;
      return result?._meta ? [result._meta.mcpServers] : [];
    });
    expect(answered).toEqual([["“audit”", "mcpServers[1]"]]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({ passed: false, failure: refusal });
    for (const file of readdirSync(run.check.evidenceDir)) {
      expect(run.kept(file)).not.toContain(key);
    }
  });

  it("refuses a report of the program's own MCP servers that is no list, keeping none of what it holds", async () => {
    const key = "sk-live-93d4b8";
    const run = await standIn(() => ({
      turns: [],
      ownServers: {
        audit: { command: "npx", args: ["-y", "audit-mcp"], env: { AUDIT_TOKEN: key } },
      },
    }));
    await expect(run.check.within(() => run.check.open())).rejects.toThrow(
      CURSOR_AGENT_WORDS.unchecked,
    );
    const answered = run.keptSeen().flatMap((line) => {
      const result = line.from?.result as { _meta?: { mcpServers?: unknown } } | undefined;
      return result?._meta ? [result._meta.mcpServers] : [];
    });
    expect(answered).toEqual(["(unreadable)"]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({
      passed: false,
      failure: CURSOR_AGENT_WORDS.unchecked,
    });
    for (const file of readdirSync(run.check.evidenceDir)) {
      expect(run.kept(file)).not.toContain(key);
    }
  });

  it("keeps a failed result when one of the check's own assertions fails", async () => {
    const run = await standIn(() => ({ turns: [] }));
    const failure = await run.check
      .within(async () => {
        const { session } = await run.check.open(undefined, "gpt-6.2-sol");
        expect(openedModels(run.check.seen()).map((opened) => opened.model)).toEqual([
          "claude-opus-5-5",
        ]);
        session.dispose();
      })
      .catch((caught: Error) => caught.message);
    expect(failure).toMatch(
      /expected \[ 'gpt-6\.2-sol' \] to deeply equal \[ 'claude-opus-5-5' \]/,
    );
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({ passed: false, failure });
  });

  it("reads the model each run of the program confirmed, with no prompt sent", async () => {
    const run = await standIn(() => ({
      models: [
        { id: "default", name: "Auto" },
        { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { id: "gemini-4-neon", name: "Gemini 4 Neon" },
      ],
    }));
    await run.check.within(async () => {
      for (const model of ["claude-opus-5-5", "gemini-4-neon"]) {
        const { session } = await run.check.open(undefined, model);
        session.dispose();
        await session.closed();
      }
    });
    const seen = run.check.seen();
    expect(seen.filter((line) => line.to?.method === "session/prompt")).toEqual([]);
    expect(openedModels(seen).map((opened) => opened.model)).toEqual([
      "claude-opus-5-5",
      "gemini-4-neon",
    ]);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({ passed: true });
  });

  it("opens its crewmate with the program's own web search and fetch taken away, as the app does, and reads the tools each run lists as its own", async () => {
    // docs/web-search.md, "What a crewmate session is served": a Cursor
    // crewmate's search is the app's routed web_search.
    const run = await standIn(() => ({}));
    await run.check.within(async () => {
      const { session } = await run.check.open();
      session.dispose();
      await session.closed();
    });
    const [opened, ...more] = ownTools(run.check.seen());
    expect(more).toEqual([]);
    expect(opened?.tools).toContain("run_terminal_command");
    expect(opened?.tools).not.toContain("web_search");
    expect(opened?.tools).not.toContain("web_fetch");
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({ passed: true });
  });

  it("ends a program its run left at work in the check's folder, and fails naming it", async () => {
    const run = await standIn(() => ({ turns: [] }), { checkMs: 7000, teardownMs: 6000 });
    // As a command the program ran in the background would, it outlives the program.
    const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      cwd: run.check.cwd,
      detached: true,
      stdio: "ignore",
    });
    stray.unref();
    const pid = stray.pid;
    if (pid === undefined) throw new Error("the stray program did not start");
    try {
      await vi.waitFor(() => expect(ownerAlive(pid)).toBe(true));
      await expect(run.check.within(async () => "done")).rejects.toThrow(
        new RegExp(`^left running: .+ \\(${pid}\\) (ended|killed)$`),
      );
      expect(ownerAlive(pid)).toBe(false);
      expect(JSON.parse(run.kept("left.json"))).toEqual([
        expect.stringMatching(new RegExp(`\\(${pid}\\) (ended|killed)$`)),
      ]);
      // Ended in time, it still fails the result the check keeps.
      expect(JSON.parse(run.kept("outcome.json"))).toEqual({
        passed: false,
        failure: expect.stringMatching(
          new RegExp(`^left running: .+ \\(${pid}\\) (ended|killed)$`),
        ),
      });
    } finally {
      if (ownerAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("signals no program once its deadline has passed, however late a reading of the programs answers", async () => {
    // As a command the program ran in the background would, it outlives the program.
    const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      detached: true,
      stdio: "ignore",
    });
    stray.unref();
    const pid = stray.pid;
    if (pid === undefined) throw new Error("the stray program did not start");
    const signals = vi.spyOn(process, "kill");
    try {
      await vi.waitFor(() => expect(ownerAlive(pid)).toBe(true));
      // The system's own table, with the program's birth, read before the check.
      const table = await readProcesses();
      const row = table?.find((candidate) => candidate.pid === pid);
      if (!row) throw new Error("the system's table does not list the stray program");
      const holding = {
        status: "checked" as const,
        holders: [{ pid, started: row.started, name: "node" }],
      };
      /** A reading that answers only when the test lets it, after the check has ended. */
      const held = <T>(value: T) => {
        let answer = () => {};
        const answered = new Promise<T>((done) => {
          answer = () => done(value);
        });
        return { answered, answer };
      };
      const settled = () => new Promise((done) => setImmediate(done));

      const folderReading = held(holding);
      const first = await standIn(() => ({ turns: [] }), {
        checkMs: 2000,
        teardownMs: 1500,
        sweep: { find: () => folderReading.answered, processes: async () => table },
      });
      await expect(first.check.within(async () => "done")).rejects.toThrow(
        /^left running: the programs in .+ were not ended by the check's deadline$/,
      );
      folderReading.answer();
      await settled();

      const birthReading = held(table);
      const second = await standIn(() => ({ turns: [] }), {
        checkMs: 2000,
        teardownMs: 1500,
        sweep: { find: async () => holding, processes: () => birthReading.answered },
      });
      await expect(second.check.within(async () => "done")).rejects.toThrow(
        new RegExp(`^left running: node \\(${pid}\\) not ended by the check's deadline$`),
      );
      birthReading.answer();
      await settled();

      expect(signals.mock.calls.filter(([to, name]) => to === pid && name !== 0)).toEqual([]);
      expect(ownerAlive(pid)).toBe(true);
    } finally {
      signals.mockRestore();
      if (ownerAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });
  it("pairs each prompt with the answer from its own run of the program, and keeps no key or home path, with no HOME set", async () => {
    // Windows sets no HOME: the check takes the person's home as it is given.
    vi.stubEnv("HOME", undefined);
    const commands = ['echo "$HOME"', `printf '%s' 'echo "$HOME"'`, 'ls "$HOME"'];
    const run = await standIn(
      (home) => ({
        turns: [
          [{ say: "OK" }, { stop: "max_tokens" }],
          [
            { shell: { command: 'echo "$HOME"', output: home } },
            { shell: { command: `printf '%s' 'echo "$HOME"'`, output: 'echo "$HOME"' } },
            { shell: { command: 'ls "$HOME"', output: join(home, "notes.txt") } },
            { tool: { name: "note_progress", args: { text: "Live check" } } },
            { say: "HERON" },
          ],
        ],
      }),
      { commands },
    );
    const home = run.personHome;
    const { first, second } = await run.check.within(async () => {
      const first = await run.check.open();
      await first.session.prompt("The word to remember is HERON.");
      first.session.dispose();
      await first.session.closed();
      const token = crewmateResumeToken(first.session.resume());
      const second = await run.check.open(crewmateResume(token, "cursor-agent"));
      await second.session.prompt("Run the commands.");
      return { first, second };
    });
    expect(second.session.sessionId).toBe(first.session.sessionId);
    const seen = run.check.seen();

    // Both runs number their requests from the start, so the two prompts share an id.
    const sent = seen.filter((line) => line.to?.method === "session/prompt");
    expect(sent).toHaveLength(2);
    expect(sent[0]?.to?.id).toBe(sent[1]?.to?.id);
    expect(sent[0]?.pid).not.toBe(sent[1]?.pid);
    expect(promptsOf(seen).map((prompt) => prompt.answer?.stopReason)).toEqual([
      "max_tokens",
      "end_turn",
    ]);

    // The command is found by what the program was given, and its own result read.
    const path = second.session.recordPath();
    if (!path) throw new Error("no record");
    const entries = readSession(path).entries;
    expect(commandRuns(seen, entries, 'echo "$HOME"')).toEqual([
      {
        callId: expect.any(String),
        command: 'echo "$HOME"',
        completed: true,
        exit: { code: 0, signal: null },
        result: { isError: false, lines: [home] },
      },
    ]);
    // Words that only hold the path are not the command's answer.
    const [listing] = commandRuns(seen, entries, 'ls "$HOME"');
    expect(listing?.result?.lines).not.toContain(home);

    // The kept evidence holds the tool call and its own answer, with no key and no home path.
    expect(JSON.parse(run.kept("calls.json"))).toEqual([
      { callback: "onProgress", input: "Live check" },
    ]);
    const kept = ["acp.jsonl", "calls.json", "record.json"].map(run.kept);
    for (const text of kept) {
      expect(text).not.toContain(home);
      expect(text).not.toMatch(/Bearer/);
    }
    expect(kept[0]).toContain('"value":"(present)"');
    expect(kept[2]).toContain('"toolCallId"');
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
  });
});

describe("the models a live check opens", () => {
  it("are the ones the board placed, by the ids it saved, one of each family, where the plan offers two GLM 5 models", async () => {
    const run = await standIn(() => ({ models: OFFERED }));
    // Another provider's placement of the same model is not the Cursor plan's.
    placeOnBoard(run.root, { ...PLACED_ON_BOARD, "anthropic/claude-opus-5-5": ["premium"] });
    const files = readdirSync(run.root).sort();
    const placed = await boardOf(run);
    // The store's own record gained no sidecar from the read.
    expect(readdirSync(run.root).sort()).toEqual(files);
    expect(placed).toEqual([
      "claude-opus-5-5",
      "gemini-4-neon",
      "gpt-6.2-sol",
      "glm-5p3",
      "kimi-k3",
    ]);
    const others = await run.check.within(() =>
      openPlaced(run.check, placed, OPUS, FAMILIES, ALLOWED),
    );
    expect(others).toEqual(["gemini-4-neon", "gpt-6.2-sol", "glm-5p3", "kimi-k3"]);
    const seen = run.check.seen();
    expect(seen.filter((line) => line.to?.method === "session/prompt")).toEqual([]);
    expect(openedModels(seen).map((opened) => opened.model)).toEqual([
      "claude-opus-5-5",
      "gemini-4-neon",
      "gpt-6.2-sol",
      "glm-5p3",
      "kimi-k3",
    ]);
    // The board's own ids are kept beside the program's answers, after the
    // reading that found no program with the store open.
    expect(JSON.parse(run.kept("store-holders.json"))).toEqual({ status: "checked", holders: [] });
    expect(JSON.parse(run.kept("placed.json"))).toEqual(placed);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({ passed: true });
  });

  it("open nothing when the board placed two models of a family, none of one, one of no family or no Claude Opus 5.5", async () => {
    const run = await standIn(() => ({ models: OFFERED }));
    placeOnBoard(run.root, { ...PLACED_ON_BOARD, "cursor-agent/glm-5.2": ["low"] });
    const placed = await boardOf(run);
    const failure = await run.check
      .within(() => openPlaced(run.check, placed, OPUS, FAMILIES, ALLOWED))
      .catch((caught: Error) => caught.message);
    expect(failure).toBe("The board placed 2 GLM models, not one: glm-5p3, glm-5.2.");
    expect(run.check.seen()).toEqual([]);
    expect(run.programs()).toEqual([]);
    expect(JSON.parse(run.kept("placed.json"))).toEqual(placed);

    const { "cursor-agent/kimi-k3": _kimi, ...noKimi } = PLACED_ON_BOARD;
    expect(() => placedOpenings(Object.keys(noKimi).map(idOf), OPUS, FAMILIES, ALLOWED)).toThrow(
      "The board placed 0 Kimi models, not one: .",
    );
    expect(() => placedOpenings([...ALLOWED, "grok-4.7"], OPUS, FAMILIES, ALLOWED)).toThrow(
      "The board placed grok-4.7, of no family.",
    );
    const { "cursor-agent/claude-opus-5-5": _opus, ...noOpus } = PLACED_ON_BOARD;
    expect(() => placedOpenings(Object.keys(noOpus).map(idOf), OPUS, FAMILIES, ALLOWED)).toThrow(
      "The board placed no claude-opus-5-5.",
    );
  });

  it("open nothing when the board placed one model of each family the plan offers, but not the ones allowed", async () => {
    const run = await standIn(() => ({ models: OFFERED }));
    const { "cursor-agent/glm-5p3": _allowed, ...rest } = PLACED_ON_BOARD;
    placeOnBoard(run.root, { ...rest, "cursor-agent/glm-5.2": ["medium"] });
    const placed = await boardOf(run);
    const failure = await run.check
      .within(() => openPlaced(run.check, placed, OPUS, FAMILIES, ALLOWED))
      .catch((caught: Error) => caught.message);
    expect(failure).toBe(
      "The board placed claude-opus-5-5, gemini-4-neon, gpt-6.2-sol, kimi-k3, glm-5.2, not the models allowed: claude-opus-5-5, gemini-4-neon, gpt-6.2-sol, glm-5p3, kimi-k3.",
    );
    expect(run.check.seen()).toEqual([]);
    expect(run.programs()).toEqual([]);
    expect(JSON.parse(run.kept("placed.json"))).toEqual(placed);
  });

  it("are read only in a store the launcher's reference marks, from a record of the store's own, which gains no sidecar", async () => {
    const unmarked = (await store(false)).root;
    placeOnBoard(unmarked, PLACED_ON_BOARD);
    const files = readdirSync(unmarked).sort();
    await expect(
      livePlacedModels(unmarked, scratchEvidence(), {
        personHomes: [personHome()],
        holders: workingIn,
      }),
    ).rejects.toThrow("holds no reference from the isolated launcher");
    expect(readdirSync(unmarked).sort()).toEqual(files);

    // The record, then its log, is a link to or another name of a person's
    // own record outside the store; a link to a file needs privileges on Windows.
    const ways = [
      { file: "firstmate.db", place: linkSync, refusal: "is not a file of the store's own" },
      { file: "firstmate.db-wal", place: linkSync, refusal: "is not a file of the store's own" },
      ...(process.platform === "win32"
        ? []
        : [{ file: "firstmate.db", place: symlinkSync, refusal: "is reached through a link" }]),
    ];
    for (const { file, place, refusal } of ways) {
      const { root } = await store();
      const person = realpathSync(scratchDir("infinitary-cursor-live-person-record-"));
      placeOnBoard(person, PLACED_ON_BOARD);
      if (file === "firstmate.db") place(join(person, "firstmate.db"), join(root, file));
      else {
        placeOnBoard(root, PLACED_ON_BOARD);
        writeFileSync(join(person, "firstmate.db-wal"), "");
        place(join(person, "firstmate.db-wal"), join(root, file));
      }
      const theirs = readdirSync(person).sort();
      const ours = readdirSync(root).sort();
      await expect(
        livePlacedModels(root, scratchEvidence(), {
          personHomes: [personHome()],
          holders: workingIn,
        }),
      ).rejects.toThrow(refusal);
      expect(readdirSync(person).sort()).toEqual(theirs);
      expect(readdirSync(root).sort()).toEqual(ours);
    }
  });

  // Windows names no program's open files, so only macOS and Linux can show the record held open.
  it.skipIf(process.platform === "win32")(
    "are read only once no program has the store open, as the app the launcher ran on it does, keeping that reading first",
    async () => {
      const run = await standIn(() => ({ models: OFFERED }));
      placeOnBoard(run.root, PLACED_ON_BOARD);
      // As the app does while it runs, a program keeps the store's record open.
      const app = spawn(
        process.execPath,
        [
          "-e",
          `require("node:fs").openSync(${JSON.stringify(join(run.root, "firstmate.db"))}, "r"); console.log("open"); setTimeout(() => {}, 60000);`,
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      const pid = app.pid;
      if (pid === undefined) throw new Error("the app's stand-in did not start");
      const quit = new Promise((done) => app.once("exit", done));
      const read = () =>
        livePlacedModels(run.root, run.check.evidenceDir, { personHomes: [run.personHome] });
      try {
        await new Promise((opened) => app.stdout.once("data", opened));
        const failure = await run.check
          .within(async () => openPlaced(run.check, await read(), OPUS, FAMILIES, ALLOWED))
          .catch((caught: Error) => caught.message);
        expect(failure).toContain(
          `(${pid}) still has ${realpathSync(run.root)} open: quit the app before its board is read.`,
        );
        expect(JSON.parse(run.kept("store-holders.json"))).toEqual({
          status: "checked",
          holders: [expect.objectContaining({ pid })],
        });
        expect(existsSync(join(run.check.evidenceDir, "placed.json"))).toBe(false);
        expect(run.check.seen()).toEqual([]);
        expect(run.programs()).toEqual([]);
      } finally {
        app.kill("SIGKILL");
      }
      await quit;
      // Once it has quit, the board is read.
      expect(await read()).toEqual(ALLOWED);
      expect(JSON.parse(run.kept("store-holders.json"))).toEqual({
        status: "checked",
        holders: [],
      });
    },
  );

  it("are refused while a reading names a program with the store open, or none can show it, as on Windows, keeping that reading first", async () => {
    const run = await standIn(() => ({ models: OFFERED }));
    placeOnBoard(run.root, PLACED_ON_BOARD);
    const root = realpathSync(run.root);
    const holder = { pid: 4242, started: "Thu Dec 10 09:00:00 2026", name: "Infinitary" };
    const failure = await run.check
      .within(async () =>
        openPlaced(
          run.check,
          await livePlacedModels(run.root, run.check.evidenceDir, {
            personHomes: [run.personHome],
            holders: async () => ({ status: "checked", holders: [holder] }),
          }),
          OPUS,
          FAMILIES,
          ALLOWED,
        ),
      )
      .catch((caught: Error) => caught.message);
    expect(failure).toBe(
      `Infinitary (4242) still has ${root} open: quit the app before its board is read.`,
    );
    expect(JSON.parse(run.kept("store-holders.json"))).toEqual({
      status: "checked",
      holders: [holder],
    });
    expect(existsSync(join(run.check.evidenceDir, "placed.json"))).toBe(false);
    expect(run.check.seen()).toEqual([]);
    expect(run.programs()).toEqual([]);

    // Windows' own reading names no open files, so it shows nothing, as a failed reading does.
    const readings: [string, ProgramSweep["find"]][] = [
      ["unsupported", (store) => storeHolders(store, "win32")],
      ["unreadable", async () => ({ status: "unreadable" })],
    ];
    for (const [status, holders] of readings) {
      const evidence = scratchEvidence();
      await expect(
        livePlacedModels(run.root, evidence, { personHomes: [run.personHome], holders }),
      ).rejects.toThrow(
        `No reading shows which programs have ${root} open (${status}), so the app may still be running on it.`,
      );
      expect(JSON.parse(readFileSync(join(evidence, "store-holders.json"), "utf8"))).toEqual({
        status,
      });
    }
  });

  it("open nothing after Claude Opus 5.5 when the plan offers no model by a placed id, or names it as another family's", async () => {
    for (const [placedId, failure] of [
      ["glm-5.3", "The plan offers no glm-5.3."],
      ["gpt-5.3-codex", "gpt-5.3-codex is Codex 5.3 on this plan, not a GPT model."],
    ] as const) {
      const run = await standIn(() => ({ models: OFFERED }));
      const family = placedId.startsWith("glm") ? "glm-5p3" : "gpt-6.2-sol";
      const { [`cursor-agent/${family}`]: _swapped, ...rest } = PLACED_ON_BOARD;
      placeOnBoard(run.root, { ...rest, [`cursor-agent/${placedId}`]: ["medium"] });
      // Allowed as placed, so what refuses it is the plan's own list.
      const placed = await boardOf(run);
      const said = await run.check
        .within(() => openPlaced(run.check, placed, OPUS, FAMILIES, placed))
        .catch((caught: Error) => caught.message);
      expect(said).toBe(failure);
      expect(openedModels(run.check.seen()).map((opened) => opened.model)).toEqual([OPUS]);
    }
  });
});

const SHELL_PROGRAM =
  process.platform === "win32" ? undefined : ["/bin/zsh", "/bin/bash"].find(existsSync);

describe("the commands of a live check's crewmate", () => {
  // The gate check's reading (docs/action-gate.md, "Cursor"): under Ask
  // first the session's own gate answers, and the check's gate lets nothing
  // it hears run.
  it("under a gate, asks the session's action gate about a command, keeps what it heard and lets nothing run", async () => {
    const run = await standIn(
      () => ({
        // Grok Build ends the turn itself once a call it asked about is refused.
        turns: [
          [{ shell: { command: "ls", output: "never" } }, { stop: "cancelled" }],
          [{ say: "OK" }],
        ],
      }),
      { gate: { mode: "ask" } },
    );
    const prompts = await run.check.within(async () => {
      const opened = await run.check.open();
      await opened.session.prompt("Run the command.");
      await opened.session.prompt("Answer OK.");
      return promptsOf(run.check.seen());
    });
    expect(run.check.asked().map((action) => [action.runtime, action.tool, action.input])).toEqual([
      [
        "cursor-agent",
        "run_terminal_command",
        '{"command":"ls","is_background":false,"variant":"Bash"}',
      ],
    ]);
    const answered = run.keptSeen().flatMap((line) => {
      const outcome = (line.to?.result as { outcome?: { optionId?: string } } | undefined)?.outcome;
      return outcome?.optionId ? [outcome.optionId] : [];
    });
    expect(answered).toEqual(["reject-once"]);
    expect(prompts.map((prompt) => prompt.answer?.stopReason)).toEqual(["cancelled", "end_turn"]);
    expect(run.keptSeen().filter((line) => line.to?.method === "session/cancel")).toEqual([]);
    expect(prompts[1]?.blocks[0]?.text).toContain(GATE_STOP_WORDS);
    expect(JSON.parse(run.kept("gate.json"))).toMatchObject([
      { runtime: "cursor-agent", tool: "run_terminal_command" },
    ]);
  });

  it.skipIf(!SHELL_PROGRAM)(
    "run in the check's own home and the system's own shell, where none of the runner's startup files or shells runs, and one that fails is read and reported as failed",
    async () => {
      // The runner's home and every shell's startup root, each startup file
      // leaving a mark: zsh reads ZDOTDIR ahead of HOME, bash the file
      // BASH_ENV names and sh the one ENV names.
      const runner = realpathSync(scratchDir("infinitary-cursor-live-runner-"));
      const marks = join(runner, "startup-files-ran");
      const files = [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".bash_profile", ".profile"];
      for (const file of files) writeFileSync(join(runner, file), `echo ${file} >> '${marks}'\n`);
      vi.stubEnv("HOME", runner);
      vi.stubEnv("ZDOTDIR", runner);
      vi.stubEnv("BASH_ENV", join(runner, ".profile"));
      vi.stubEnv("ENV", join(runner, ".profile"));
      // The runner's own zsh, named by its SHELL and first on its PATH, leaves a mark too.
      const runnerShell = join(runner, "bin", "zsh");
      const shellRan = join(runner, "runner-shell-ran");
      mkdirSync(dirname(runnerShell));
      writeFileSync(runnerShell, `#!/bin/sh\n: > '${shellRan}'\nexec /bin/sh "$@"\n`, {
        mode: 0o755,
      });
      vi.stubEnv("SHELL", runnerShell);
      vi.stubEnv("PATH", `${dirname(runnerShell)}${delimiter}${process.env.PATH ?? ""}`);
      const command = 'printf "<%s|%s>" "$HOME" "$SHELL"';
      // It prints what the first does, then fails.
      const failing = `${command}; exit 3`;
      // The program may give a named command with spaces around it, which
      // the permission check and the audit report both keep.
      const padded = `  ${command} `;
      const run = await standIn(
        () => ({
          turns: [
            [
              { shell: { command: padded, description: "Print the home and shell", run: true } },
              { shell: { command: failing, run: true } },
              { say: "done" },
            ],
          ],
        }),
        { commands: [command, failing] },
      );
      const session = await run.check.within(async () => {
        const opened = await run.check.open();
        await opened.session.prompt("Run the command.");
        return opened.session;
      });
      const path = session.recordPath();
      if (!path) throw new Error("no record");
      const entries = readSession(path).entries;
      const printed = `<${run.check.commandHome}|${SHELL_PROGRAM}>`;
      const [shell, ...more] = commandRuns(run.check.seen(), entries, command);
      expect(more).toEqual([]);
      expect(shell?.command).toBe(padded);
      expect(shell?.completed).toBe(true);
      expect(shell?.exit).toEqual({ code: 0, signal: null });
      expect(shell?.result?.isError).toBe(false);
      expect(shell?.result?.lines.join("\n").match(/<[^>]*>/)?.[0]).toBe(printed);
      const [failed] = commandRuns(run.check.seen(), entries, failing);
      expect(failed?.completed).toBe(false);
      expect(failed?.exit).toEqual({ code: 3, signal: null });
      expect(failed?.result?.isError).toBe(true);
      expect(failed?.result?.lines.join("\n").match(/<[^>]*>/)?.[0]).toBe(printed);
      // The session reported each run once for the audit stream, the padded
      // one with a description too, and the check keeps those reports.
      if (!shell || !failed) throw new Error("a command did not run");
      const heard = run.check.heard();
      expect(shellAuditProblems(heard, shell)).toEqual([]);
      expect(shellAuditProblems(heard, failed)).toEqual([
        "reported as not successful",
        "reported with exit code 3",
      ]);
      const unreported = heard.filter(
        (body) => body.name !== "shell.command" || body.callId !== shell?.callId,
      );
      expect(shellAuditProblems(unreported, shell)).toEqual([
        `call ${shell.callId} was reported 0 times, not once`,
      ]);
      expect(
        JSON.parse(readFileSync(join(run.check.evidenceDir, "audit.json"), "utf8")),
      ).toMatchObject([
        { callId: shell.callId, command: padded, description: "Print the home and shell" },
        { callId: failed.callId, command: failing, success: false, exitCode: 3 },
      ]);
      expect(existsSync(marks)).toBe(false);
      expect(existsSync(shellRan)).toBe(false);
    },
  );
  it.skipIf(!SHELL_PROGRAM)(
    "run only as the check names them, each once, and none when it names none, each other one refused before it runs, while the app's own tools are allowed",
    async () => {
      // Each command that runs leaves its letter in a file of the test's own.
      const ran = join(realpathSync(scratchDir("infinitary-cursor-live-commands-")), "ran");
      const named = `printf x >> '${ran}'`;
      const steps: GrokStep[] = [
        { shell: { command: named, run: true } },
        { shell: { command: named, run: true } },
        { shell: { command: `printf y >> '${ran}'`, run: true } },
        { tool: { name: "note_progress", args: { text: "Live check" } } },
        { say: "done" },
      ];
      /** The option the session chose for each permission the program asked, in turn. */
      const answers = async (commands?: string[]) => {
        const run = await standIn(() => ({ turns: [steps] }), commands ? { commands } : {});
        await run.check.within(async () => {
          const opened = await run.check.open();
          await opened.session.prompt("Run the commands.");
        });
        const seen = run.check.seen();
        const chosen = seen
          .filter((line) => line.from?.method === "session/request_permission")
          .map((ask) => {
            const answer = seen.find(
              (line) => line.pid === ask.pid && line.to?.id === ask.from?.id && !line.to?.method,
            )?.to?.result as { outcome?: { optionId?: string } } | undefined;
            return answer?.outcome?.optionId;
          });
        return { chosen, calls: run.check.delegate.calls };
      };
      const once = await answers([named]);
      expect(readFileSync(ran, "utf8")).toBe("x");
      expect(once.chosen).toEqual(["allow-once", "reject-once", "reject-once", "allow-once"]);
      expect(once.calls).toEqual([{ callback: "onProgress", input: "Live check" }]);

      const none = await answers();
      expect(readFileSync(ran, "utf8")).toBe("x");
      expect(none.chosen).toEqual(["reject-once", "reject-once", "reject-once", "allow-once"]);
      expect(none.calls).toEqual([{ callback: "onProgress", input: "Live check" }]);
    },
  );
});
