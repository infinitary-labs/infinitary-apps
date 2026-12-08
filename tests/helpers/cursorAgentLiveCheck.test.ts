import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cursorAgentAccountHome,
  cursorAgentConfigFile,
  cursorAgentTokenFile,
} from "../../src/core/cursorAgent/cursorAgentFolder";
import { CURSOR_AGENT_WORDS } from "../../src/core/cursorAgent/cursorAgentSession";
import { hostEnv } from "../../src/core/hostEnv";
import { crewmateResume, crewmateResumeToken } from "../../src/core/orchestrator/crewSession";
import { readSession } from "../../src/core/storage/sessionReader";
import { seedAccountRegistry, seedAccountRoot, seedAccountStore } from "../e2e/accountFixtures";
import {
  commandRuns,
  liveCrewmate,
  liveCursorAccount,
  processesOf,
  promptsOf,
  readTap,
} from "./cursorAgentLiveCheck";
import { grokInspectReport } from "./grokInspect";
import type { GrokScenario } from "./grokStandIn";
import { ownerAlive } from "./runTempRoot";
import { scratchDir } from "./scratchDirs";

/**
 * Intent: the Cursor backend's live check (outside request #379's approved
 * plan: "one opt-in live test spends one turn after asking", in an
 * app-owned folder away from the person's own) runs only on an account the
 * app's own sign-in made in a scratch store, never writes the person's
 * config or reads their sign-in, reads each answer from the run of the
 * program that gave it, finds the program's shell command by what it was
 * given, and leaves its evidence and no program behind, even when the
 * program never answers. Each part runs here on the scripted stand-in
 * (`tests/helpers/grokStandIn.ts`), before the person's plan is spent.
 */

const STAND_IN = join(import.meta.dirname, "grokStandIn.ts");
const ACCOUNT = "acct_live";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A scratch store whose vault holds one Cursor account, signed in, as the app's sign-in leaves it. */
function store(): { root: string; home: string } {
  const root = realpathSync(scratchDir("infinitary-cursor-live-store-"));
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
  it("is the one Cursor account the store's vault holds", () => {
    const { root } = store();
    expect(liveCursorAccount(root)).toEqual({
      accountId: ACCOUNT,
      home: join(root, "accounts", "cursor-agent", ACCOUNT, "home"),
    });
  });

  it("is refused when the store's vault holds no Cursor account, whatever folders it has", () => {
    const { root } = store();
    seedAccountRegistry(root, []);
    expect(() => liveCursorAccount(root)).toThrow("holds 0 Cursor accounts");
  });

  it("is refused when the store lies in the person's home folder", () => {
    const { root } = store();
    vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", dirname(root));
    expect(() => liveCursorAccount(root)).toThrow("lies in the person's home folder");
  });

  it("is refused when its sign-in is another name of a file outside the store, which stays as it was", () => {
    const { root, home } = store();
    const person = personal();
    const token = cursorAgentTokenFile(home);
    // A second name for the person's own file: no link to see, one file.
    rmSync(token);
    linkSync(person.token, token);
    expect(() => liveCursorAccount(root)).toThrow("is not a file of the store's own");
    expect(readFileSync(person.token, "utf8")).toBe('{"person":"sign-in"}');
  });

  it("is refused when its folder is a link to a folder outside the store", () => {
    const { root, home } = store();
    const outside = realpathSync(scratchDir("infinitary-cursor-live-outside-"));
    mkdirSync(dirname(cursorAgentTokenFile(outside)), { recursive: true });
    writeFileSync(cursorAgentTokenFile(outside), "{}");
    rmSync(home, { recursive: true });
    // A junction, which Windows makes without the right to make links, is an ordinary folder link elsewhere.
    symlinkSync(outside, home, "junction");
    expect(() => liveCursorAccount(root)).toThrow("is reached through a link");
    expect(readdirSync(dirname(cursorAgentConfigFile(outside)))).toEqual(["auth.json"]);
  });

  it("is refused when its config is a folder", () => {
    const { root, home } = store();
    mkdirSync(cursorAgentConfigFile(home));
    expect(() => liveCursorAccount(root)).toThrow("is not a file of the store's own");
  });

  // Windows makes a link to a file only for a person given that right.
  it.skipIf(process.platform === "win32")(
    "is refused when its config is a link to the person's own, which stays as it was",
    () => {
      const { root, home } = store();
      const person = personal();
      symlinkSync(person.config, cursorAgentConfigFile(home));
      expect(() => liveCursorAccount(root)).toThrow("is reached through a link");
      expect(readFileSync(person.config, "utf8")).toBe("# the person's own config\n");
    },
  );
});

/** A live check's crewmate on a scratch store's account, with the stand-in playing the program. */
function standIn(scenario: Omit<GrokScenario, "inspect">, isolationWaitMs?: number) {
  const { root, home } = store();
  const scenarioPath = join(root, "scenario.json");
  const standInLog = join(root, "grok-log.jsonl");
  writeFileSync(standInLog, "");
  const check = liveCrewmate({
    ...liveCursorAccount(root),
    program: () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, standInLog] }),
    model: "claude-opus-5-5",
    instructions: "You are a crewmate checking your tools.",
    ...(isolationWaitMs !== undefined ? { isolationWaitMs } : {}),
  });
  const personHome = join(root, "person");
  writeFileSync(
    scenarioPath,
    JSON.stringify({
      ...scenario,
      inspect: { report: grokInspectReport("inspect-isolated", { cwd: check.cwd, personHome }) },
    }),
  );
  const evidence = realpathSync(scratchDir("infinitary-cursor-live-evidence-"));
  const kept = (file: string) => readFileSync(join(evidence, file), "utf8");
  return { check, evidence, kept, home };
}

describe("a live check on the scripted stand-in", () => {
  it("keeps its evidence and ends the program when the program never says what it would load", async () => {
    const run = standIn({ inspectWait: { from: 1, until: "never" } }, 300);
    await expect(
      run.check.within({ folder: run.evidence, name: "hang" }, () => run.check.open()),
    ).rejects.toThrow(CURSOR_AGENT_WORDS.unchecked);
    const log = run.check.tapped();
    const [program] = log.filter((line) => line.args);
    expect(program?.args?.slice(-2)).toEqual(["inspect", "--json"]);
    // The session killed the pass-through at the deadline; its watcher ended the program.
    expect(log).toContainEqual({ pid: program?.pid, orphaned: true });
    expect(processesOf(log).filter(ownerAlive)).toEqual([]);
    expect(JSON.parse(run.kept("hang.left.json"))).toEqual([]);
    expect(readTap(join(run.evidence, "hang.acp.jsonl"))).toContainEqual({
      pid: program?.pid,
      orphaned: true,
    });
  });

  it("pairs each prompt with the answer from its own run of the program, and keeps no key or home path", async () => {
    const home = hostEnv().HOME as string;
    const run = standIn({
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
    });
    const { first, second } = await run.check.within(
      { folder: run.evidence, name: "resume" },
      async () => {
        const first = await run.check.open();
        await first.session.prompt("The word to remember is HERON.");
        first.session.dispose();
        await first.session.closed();
        const token = crewmateResumeToken(first.session.resume());
        const second = await run.check.open(crewmateResume(token, "cursor-agent"));
        await second.session.prompt("Run the commands.");
        return { first, second };
      },
    );
    expect(second.session.sessionId).toBe(first.session.sessionId);
    const log = run.check.tapped();

    // Both runs number their requests from the start, so the two prompts share an id.
    const sent = log.filter((line) => line.to?.method === "session/prompt");
    expect(sent).toHaveLength(2);
    expect(sent[0]?.to?.id).toBe(sent[1]?.to?.id);
    expect(promptsOf(log).map((prompt) => prompt.answer?.stopReason)).toEqual([
      "max_tokens",
      "end_turn",
    ]);

    // The command is found by what the program was given, and its own result read.
    const path = second.session.recordPath();
    if (!path) throw new Error("no record");
    const entries = readSession(path).entries;
    const echo = commandRuns(log, entries, 'echo "$HOME"');
    expect(echo).toEqual([
      { callId: expect.any(String), completed: true, result: { isError: false, lines: [home] } },
    ]);
    // Words that only hold the path are not the command's answer.
    const [listing] = commandRuns(log, entries, 'ls "$HOME"');
    expect(listing?.result?.lines).not.toContain(home);

    // The kept evidence holds the tool call and its own answer, with no key and no home path.
    expect(JSON.parse(run.kept("resume.calls.json"))).toEqual([
      { callback: "onProgress", input: "Live check" },
    ]);
    const kept = ["resume.acp.jsonl", "resume.calls.json", "resume.record.json"].map(run.kept);
    for (const text of kept) {
      expect(text).not.toContain(home);
      expect(text).not.toMatch(/Bearer/);
    }
    expect(kept[2]).toContain('"toolCallId"');
    expect(JSON.parse(run.kept("resume.left.json"))).toEqual([]);
  });
});
