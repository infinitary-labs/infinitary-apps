import { spawn } from "node:child_process";
import {
  cpSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cursorAgentAccountHome,
  cursorAgentConfigFile,
  cursorAgentTokenFile,
} from "../../src/core/cursorAgent/cursorAgentFolder";
import { CURSOR_AGENT_WORDS } from "../../src/core/cursorAgent/cursorAgentSession";
import { crewmateResume, crewmateResumeToken } from "../../src/core/orchestrator/crewSession";
import { readSession } from "../../src/core/storage/sessionReader";
import { seedAccountRegistry, seedAccountRoot, seedAccountStore } from "../e2e/accountFixtures";
import {
  commandRuns,
  liveCrewmate,
  liveCursorAccount,
  openedModels,
  promptsOf,
  type Seen,
} from "./cursorAgentLiveCheck";
import { grokInspectReport } from "./grokInspect";
import type { GrokScenario } from "./grokStandIn";
import { issueStoreReference } from "./launchedStore";
import { ownerAlive } from "./runTempRoot";
import { scratchDir } from "./scratchDirs";

/**
 * Intent: the Cursor backend's live check (outside request #379's approved
 * plan: "one opt-in live test spends one turn after asking", in an
 * app-owned folder away from the person's own) runs only on an account the
 * app's own sign-in made in a store the isolated launcher made and saw the
 * app open, never writes the person's config or reads their sign-in, reads
 * each answer from the run of the program that gave it and the model each
 * run confirmed (the request names Claude Opus 5.5 among the plan's
 * models), finds the program's shell command by what it was given, has
 * somewhere to keep its evidence before anything starts, and ends by one
 * deadline with its evidence, how it ended included, and no program left
 * behind, even when the program never answers. Each part runs here on the
 * scripted stand-in (`tests/helpers/grokStandIn.ts`), before the person's
 * plan is spent.
 */

const STAND_IN = join(import.meta.dirname, "grokStandIn.ts");
const ACCOUNT = "acct_live";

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
 * which the scenario may name.
 */
async function standIn(
  scenario: (personHome: string) => Omit<GrokScenario, "inspect">,
  options: { isolationWaitMs?: number; checkMs?: number; teardownMs?: number } = {},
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
        report: grokInspectReport("inspect-isolated", { cwd: check.cwd, personHome: home }),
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
  return { check, kept, keptSeen, programs, personHome: home };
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
      checkMs: 4000,
      teardownMs: 2500,
    });
    await expect(
      run.check.within(async () => {
        const { session } = await run.check.open();
        await session.prompt("Wait.");
      }),
    ).rejects.toThrow("the check did not finish within 1.5 s");
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    const seen = run.keptSeen();
    const [sent, ...more] = seen.filter((line) => line.to?.method === "session/prompt");
    expect(more).toEqual([]);
    expect(seen.filter((line) => line.pid === sent?.pid && line.from?.id === sent?.to?.id)).toEqual(
      [],
    );
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
  });

  it("still ends its program when its evidence is lost, and fails saying so", async () => {
    const run = await standIn(() => ({ turns: [[{ wait: "forever" }]] }), {
      checkMs: 4000,
      teardownMs: 2500,
    });
    await expect(
      run.check.within(async () => {
        const { session } = await run.check.open();
        rmSync(run.check.evidenceDir, { recursive: true });
        await session.prompt("Wait.");
      }),
    ).rejects.toThrow(/did not finish within 1\.5 s; evidence not kept: /);
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
  });

  it("ends an opening that never finishes through its own session by the check's deadline, keeping how the check ended", async () => {
    const run = await standIn(() => ({ neverOpens: true }), { checkMs: 4000, teardownMs: 2500 });
    const started = Date.now();
    await expect(run.check.within(() => run.check.open())).rejects.toThrow(
      /^the check did not finish within 1\.5 s$/,
    );
    expect(Date.now() - started).toBeLessThanOrEqual(4000);
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    // Its own session ended the program, so none was left for the check to end.
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
    expect(run.keptSeen().filter((line) => line.inspected)).toEqual([
      { inspected: { outcome: "isolated" } },
    ]);
    expect(run.keptSeen().some((line) => line.to?.method === "session/new")).toBe(true);
    expect(JSON.parse(run.kept("outcome.json"))).toEqual({
      passed: false,
      failure: "the check did not finish within 1.5 s",
    });
  });

  it("ends a program check that never answers through its own session by the check's deadline", async () => {
    const run = await standIn(() => ({ inspectWait: { from: 1, until: "never" } }), {
      checkMs: 4000,
      teardownMs: 2500,
    });
    await expect(run.check.within(() => run.check.open())).rejects.toThrow(
      /^the check did not finish within 1\.5 s$/,
    );
    expect(run.programs().length).toBeGreaterThan(0);
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    expect(JSON.parse(run.kept("left.json"))).toEqual([]);
    expect(run.keptSeen()).toEqual([
      { inspected: { outcome: "unchecked", why: "the session ended before inspect answered" } },
    ]);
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

  it("ends a program its run left at work in the check's folder, and fails naming it", async () => {
    const run = await standIn(() => ({ turns: [] }), { checkMs: 4000, teardownMs: 3000 });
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
    } finally {
      if (ownerAlive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("pairs each prompt with the answer from its own run of the program, and keeps no key or home path, with no HOME set", async () => {
    // Windows sets no HOME: the check takes the person's home as it is given.
    vi.stubEnv("HOME", undefined);
    const run = await standIn((home) => ({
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
    }));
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
      { callId: expect.any(String), completed: true, result: { isError: false, lines: [home] } },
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
