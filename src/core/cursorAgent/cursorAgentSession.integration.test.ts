import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { CrewApproval } from "@shared/approvalMode";
import type { ShellAuditBody } from "@shared/auditEvents";
import type { CutOff } from "@shared/authFailure";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { PolicyLocked } from "@shared/managedPolicy";
import type { WebSearchChoice } from "@shared/webSearch";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { grokInspectReport } from "../../../tests/helpers/grokInspect";
import type { GrokScenario } from "../../../tests/helpers/grokStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import {
  crewmateResume,
  crewmateResumeToken,
  crewmateSessionSpec,
} from "../orchestrator/crewSession";
import { crewWebSearch } from "../orchestrator/crewWebSearch";
import { appPathsFor } from "../paths";
import { actionKey } from "../policy/actionOrder";
import type { ActionGateAsk } from "../policy/gateCall";
import { HomeWebSearch } from "../search/webSearchService";
import {
  LOCAL_MACHINE_ID,
  type ModelSession,
  type SessionEvent,
  type SessionResume,
  type SessionSpec,
} from "../session/session";
import { boundTool } from "../session/tools";
import { readSession, sessionAssistantLines, sessionToolCalls } from "../storage/sessionReader";
import { cursorAgentEnv, ensureCursorAgentShell } from "./cursorAgentFolder";
import { CursorAgentOffers } from "./cursorAgentModels";
import { CURSOR_AGENT_WORDS, type CursorAgentSeen } from "./cursorAgentSession";
import { createCursorAgentSessionFactory } from "./session";

/**
 * Intent: outside request #379, the Cursor crewmate backend
 * `docs/cursor-agent-client.md` describes - instructions at the head of the
 * first prompt, the app's tools over loopback MCP with a per-session key,
 * allow-once permissions, cancel, resume by a prefixed token and the app's
 * own record; the program runs in an app-owned folder away from the
 * person's own rules and MCP servers, or the session refuses; unsafe data
 * readers never run on it. The stand-in
 * (`tests/helpers/grokStandIn.ts`) plays Grok Build as a real child process
 * with the shapes the installed program gave in the program check; no
 * Cursor sign-in or network service is used.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/grokStandIn.ts");
const OPUS = { id: "claude-opus-5-5", name: "Claude Opus 5.5" };
const SOL = { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" };
const AUTO = { id: "default", name: "Auto" };
/** The usage the installed 2.0.13 answered its first probe prompt with: 6 + 32141 + 32490. */
const PROBE_USAGE = {
  inputTokens: 64637,
  outputTokens: 359,
  totalTokens: 64996,
  cachedReadTokens: 32141,
  cacheCreationTokens: 32490,
  reasoningTokens: 0,
  modelCalls: 2,
  numTurns: 2,
};

const open: ModelSession[] = [];
afterEach(async () => {
  for (const session of open.splice(0)) {
    session.dispose();
    await session.closed();
  }
  vi.unstubAllEnvs();
});

const noteTool = boundTool({
  name: "note_progress",
  label: "Note progress",
  description: "Put one line on the task's timeline.",
  parameters: Type.Object({ text: Type.String() }),
  run: ({ text }) => ({ text: `Noted: ${text}` }),
});

/** How each assistant message in a session's record ended, in order. */
function recordStops(session: ModelSession): unknown[] {
  const path = session.recordPath();
  if (!path) throw new Error("no record");
  return readSession(path).entries.flatMap((entry) => {
    const message = entry.message as { role?: string; stopReason?: string } | undefined;
    return entry.type === "message" && message?.role === "assistant" ? [message.stopReason] : [];
  });
}

function setUp(
  scenario: Omit<GrokScenario, "inspect"> & { inspect?: GrokScenario["inspect"] | "outside" },
  options: {
    model?: string;
    signedIn?: boolean;
    offers?: CursorAgentOffers;
    /** Hears the models offered in place of `offers`. */
    onOffered?: () => void;
    isolationWaitMs?: number;
    observe?: (seen: CursorAgentSeen) => void;
    stopOpening?: AbortSignal;
    approval?: CrewApproval;
    actionGate?: ActionGateAsk;
    hooks?: NonNullable<SessionSpec["hooks"]>;
  } = {},
) {
  const root = scratchDir("infinitary-cursor-agent-");
  const personHome = join(root, "person");
  mkdirSync(personHome);
  const cwd = join(root, "project");
  mkdirSync(cwd);
  // The account's folder in the vault; the program runs in its `home`.
  const accountHome = join(root, "account", "home");
  if (options.signedIn !== false) {
    mkdirSync(join(accountHome, ".grok"), { recursive: true });
    writeFileSync(join(accountHome, ".grok", "auth.json"), "{}");
  }
  const recordDir = join(root, "record");
  const scenarioPath = join(root, "scenario.json");
  const logPath = join(root, "grok-log.jsonl");
  const inspect =
    scenario.inspect === "outside"
      ? { report: grokInspectReport("inspect-outside", { cwd, personHome }) }
      : (scenario.inspect ?? {
          report: grokInspectReport("inspect-isolated", { cwd, personHome }),
        });
  writeFileSync(scenarioPath, JSON.stringify({ ...scenario, inspect }));
  writeFileSync(logPath, "");
  const launches: string[][] = [];
  const cutOffs: [string, CutOff][] = [];
  const factory = createCursorAgentSessionFactory({
    clientVersion: "9.9.9-test",
    cancelGraceMs: 2_000,
    home: personHome,
    accountHome: (accountId) => (accountId === "acct_cursor" ? accountHome : undefined),
    onCutOff: (accountId, cutOff) => cutOffs.push([accountId, cutOff]),
    ...(options.isolationWaitMs ? { isolationWaitMs: options.isolationWaitMs } : {}),
    ...(options.offers ? { onOffered: options.offers.note.bind(options.offers) } : {}),
    ...(options.onOffered ? { onOffered: options.onOffered } : {}),
    ...(options.observe ? { observe: options.observe } : {}),
    ...(options.stopOpening ? { stopOpening: options.stopOpening } : {}),
    program: () => {
      const args = [STAND_IN, scenarioPath, logPath];
      launches.push(args);
      return { command: process.execPath, args };
    },
  });
  const spec = codingSpec({
    binding: { backend: "cursor-agent", accountId: "acct_cursor" },
    cwd,
    instructions: "You are a crewmate on the print shop project.",
    tools: [noteTool],
    recordDir,
    ...(options.model ? { model: { provider: CURSOR_AGENT_PROVIDER_ID, id: options.model } } : {}),
  });
  const approval = options.approval;
  if (approval) spec.approval = () => approval;
  if (options.actionGate) spec.actionGate = options.actionGate;
  if (options.hooks) spec.hooks = options.hooks;
  const events: SessionEvent[] = [];
  const start = async (resume?: SessionResume, changed: Partial<SessionSpec> = {}) => {
    const base = { ...spec, ...changed };
    const session = await factory.open(
      resume && base.shape.turns === "rolling"
        ? { ...base, shape: { ...base.shape, record: { ...base.shape.record, resume } } }
        : base,
    );
    open.push(session);
    session.subscribe((event) => events.push(event));
    return session;
  };
  const log = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const prompts = () =>
    log()
      .filter((entry) => entry.method === "session/prompt")
      .map((entry) => (entry.params as { prompt: { text: string }[] }).prompt.map((b) => b.text));
  const starts = () =>
    log().flatMap((entry) =>
      Array.isArray(entry.args)
        ? [entry as { args: string[]; cwd: string; env: Record<string, unknown> }]
        : [],
    );
  return {
    start,
    events,
    log,
    prompts,
    starts,
    launches,
    cutOffs,
    spec,
    cwd,
    accountHome,
    recordDir,
  };
}

describe("a Cursor crewmate under the action gate", () => {
  // The action gate's rule that every crewmate call on every model passes it
  // (docs/action-gate.md, "Cursor"): Ask first holds a Cursor crewmate's
  // shell command, and the app's own tools pass.
  it("asks the gate before each call the program asks leave for, but the app's own tools", async () => {
    const asked: GateAction[] = [];
    const ask = async (action: GateAction): Promise<GateVerdict> => {
      asked.push(action);
      return {
        run: false,
        step: "ask",
        key: actionKey(action),
        text: "Stopped by the action gate.",
      };
    };
    const run = setUp(
      {
        models: [AUTO, OPUS],
        currentModel: AUTO.id,
        turns: [
          // Grok Build ends the turn itself once a call it asked about is
          // refused (docs/action-gate.md, "Cursor").
          [
            { tool: { name: "note_progress", args: { text: "Fetching" } } },
            { shell: { command: "curl https://example.com", output: "never" } },
            { stop: "cancelled" },
          ],
          [{ say: "Second turn." }],
        ],
      },
      { model: OPUS.id, approval: { mode: "ask" }, actionGate: ask },
    );
    const session = await run.start();
    await session.prompt("Fetch the page.");

    const answers = run.log().flatMap((entry) => ("permission" in entry ? [entry.permission] : []));
    expect(answers).toEqual([
      { outcome: { outcome: "selected", optionId: "allow-once" } },
      { outcome: { outcome: "selected", optionId: "reject-once" } },
    ]);
    expect(asked).toEqual([
      expect.objectContaining({
        runtime: "cursor-agent",
        tool: "run_terminal_command",
        input: '{"command":"curl https://example.com","is_background":false,"variant":"Bash"}',
      }),
    ]);
    expect(run.log()).toContainEqual({
      toolResult: { content: [{ type: "text", text: "Noted: Fetching" }] },
    });
    // A refused call ends the turn stopped, not failed, with no cancel of the session's own.
    expect(run.events.map((event) => event.type)).toContain("turn_end");
    expect(run.events.map((event) => event.type)).not.toContain("turn_failed");
    expect(run.log().filter((entry) => entry.method === "session/cancel")).toEqual([]);

    // The protocol's rejection carries no words: the reason heads the next
    // prompt, set apart from the person's words.
    await session.prompt("Go on.");
    expect(run.prompts()[1]?.join("")).toContain("Stopped by the action gate.\n\nGo on.");
  });
});

/** One turned-on hook of the person's, as the Hooks row keeps it, with no files of its own. */
function personHook(
  event: "PreToolUse" | "PostToolUse",
  matcher: string,
  script: string,
): NonNullable<SessionSpec["hooks"]> {
  return {
    runs: () => [
      {
        id: "user-hook",
        name: "Claude Code user settings: hook",
        event,
        matcher,
        timeout: 10,
        parts: [script],
        files: [],
      },
    ],
    context: { copies: undefined, owner: "task-1" },
  };
}

describe("a Cursor crewmate under the person's hooks", () => {
  // The person's hooks hold for crew work on every model (docs/hooks.md):
  // a Cursor crewmate's calls reach them at the same gate, named as Claude
  // Code names them, under Full access where only the hook stands between
  // the model and the call.
  const gateHears =
    (asked: GateAction[]): ActionGateAsk =>
    async (action: GateAction): Promise<GateVerdict> => {
      asked.push(action);
      return action.hook
        ? { run: false, step: "hook", key: actionKey(action), text: action.hook.words }
        : { run: true, step: "full", key: actionKey(action) };
    };

  it("refuses a command a hook denies before it runs, as Bash, and the next prompt opens with the hook's words", async () => {
    const asked: GateAction[] = [];
    const run = setUp(
      {
        models: [AUTO, OPUS],
        currentModel: AUTO.id,
        turns: [
          [{ shell: { command: "touch notes.txt", output: "never" } }, { stop: "cancelled" }],
          [{ say: "Understood." }],
        ],
      },
      {
        model: OPUS.id,
        approval: { mode: "full" },
        actionGate: gateHears(asked),
        hooks: personHook(
          "PreToolUse",
          "Bash",
          `input=$(cat); case "$input" in *touch*) echo "no new files from the shell" >&2; exit 2;; esac; exit 0`,
        ),
      },
    );
    const session = await run.start();
    await session.prompt("Make a notes file.");
    const answers = run.log().flatMap((entry) => ("permission" in entry ? [entry.permission] : []));
    expect(answers).toEqual([{ outcome: { outcome: "selected", optionId: "reject-once" } }]);
    expect(asked.map((action) => action.hook?.answer)).toEqual(["deny"]);
    await session.prompt("Go on.");
    expect(run.prompts()[1]?.join("")).toContain("no new files from the shell");
  });

  it("names the app's own tools to a hook as Claude Code does", async () => {
    const asked: GateAction[] = [];
    const run = setUp(
      {
        models: [AUTO, OPUS],
        currentModel: AUTO.id,
        turns: [
          [{ tool: { name: "note_progress", args: { text: "Halfway" } } }, { stop: "cancelled" }],
          [{ say: "Understood." }],
        ],
      },
      {
        model: OPUS.id,
        approval: { mode: "full" },
        actionGate: gateHears(asked),
        hooks: personHook(
          "PreToolUse",
          "mcp__infinitary__note_progress",
          `input=$(cat); case "$input" in *Halfway*) echo "no notes yet" >&2; exit 2;; esac; exit 0`,
        ),
      },
    );
    const session = await run.start();
    await session.prompt("Note your progress.");
    const answers = run.log().flatMap((entry) => ("permission" in entry ? [entry.permission] : []));
    expect(answers).toEqual([{ outcome: { outcome: "selected", optionId: "reject-once" } }]);
    expect(asked.map((action) => action.hook?.answer)).toEqual(["deny"]);
    expect(run.log()).not.toContainEqual({
      toolResult: { content: [{ type: "text", text: "Noted: Halfway" }] },
    });
  });

  it("ends the turn when an after-call hook fails a finished command, and the next prompt opens with its words", async () => {
    const run = setUp(
      {
        models: [AUTO, OPUS],
        currentModel: AUTO.id,
        turns: [
          [
            { shell: { command: "npm test", output: "1 failing" } },
            { wait: "cancel" },
            { say: "Never reached." },
          ],
          [{ say: "Fixed." }],
        ],
      },
      {
        model: OPUS.id,
        approval: { mode: "full" },
        hooks: personHook(
          "PostToolUse",
          "Bash",
          `cat >/dev/null; echo "tests must pass before going on" >&2; exit 2`,
        ),
      },
    );
    const session = await run.start();
    await session.prompt("Run the tests.");
    // The app cancelled the turn the stand-in held open after the command.
    expect(run.log().some((entry) => entry.method === "session/cancel")).toBe(true);
    expect(run.events.map((event) => event.type)).not.toContain("turn_failed");
    await session.prompt("Go on.");
    expect(run.prompts()[1]?.join("")).toContain("tests must pass before going on");
  });
});

describe("a Cursor crewmate on Grok Build", () => {
  it("runs a turn through the program in the account's own folder, serves the app's tools with a key, allows each call once and keeps a record the app reads", async () => {
    // A variable of the program's own or xAI's could point it at the person's sign-in or key.
    vi.stubEnv("XAI_API_KEY", "xai-person-key");
    vi.stubEnv("GROK_HOME", "/Users/person/.grok");
    // The person's zsh, a program of the test's own, so the account's shell
    // is named the same on a computer with no zsh of its own.
    const personShell = join(scratchDir("infinitary-cursor-person-shell-"), "zsh");
    writeFileSync(personShell, "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("SHELL", personShell);
    const run = setUp(
      {
        models: [AUTO, OPUS, SOL],
        currentModel: AUTO.id,
        turns: [
          [
            { think: "Check the tests first." },
            { search: "infinitary__note_progress" },
            { tool: { name: "note_progress", args: { text: "Tests pass" } } },
            { say: "Done: the tests pass." },
            { usage: PROBE_USAGE },
          ],
          [{ say: "Second turn." }],
        ],
      },
      { model: OPUS.id },
    );
    const session = await run.start();

    // It asked what the program would load, then started its mode for other
    // apps, both in the working copy with the account's folder as its home.
    expect(run.starts().map((entry) => entry.args)).toEqual([
      ["inspect", "--json"],
      ["agent", "--no-leader", "stdio"],
    ]);
    // On macOS and Linux the program runs commands in the account's shell,
    // named as the person's zsh, which gives them back the person's home.
    // Windows has no such shell, so there the program keeps the person's
    // home and profile folder, which its commands inherit.
    const windows = process.platform === "win32";
    for (const entry of run.starts()) {
      expect(entry.cwd).toBe(realpathSync(run.cwd));
      expect(entry.env).toEqual({
        HOME: windows ? (process.env.HOME ?? null) : run.accountHome,
        GROK_HOME: join(run.accountHome, ".grok"),
        USERPROFILE: process.env.USERPROFILE ?? null,
        BROWSER: process.env.BROWSER ?? null,
        GROK_DISABLE_AUTOUPDATER: "1",
        SHELL: windows ? personShell : join(run.accountHome, ".infinitary", "shell", "zsh"),
        leaked: [],
      });
    }
    // The folder's config keeps the person's own rules, skills, hooks and
    // servers out.
    const config = readFileSync(join(run.accountHome, ".grok", "config.toml"), "utf8");
    expect(config).toContain("[compat.claude]\nagents = false\nhooks = false\nmcps = false");

    const init = run.log().find((entry) => entry.method === "initialize");
    expect((init?.params as { clientInfo?: unknown } | undefined)?.clientInfo).toEqual({
      name: "infinitary",
      title: "Infinitary",
      version: "9.9.9-test",
    });
    // The tool server's key rides the session request only, never the command line.
    expect(run.launches.flat().join(" ")).not.toMatch(/Bearer/);
    const created = run.log().find((entry) => entry.method === "session/new");
    expect((created?.params as { mcpServers?: unknown[] } | undefined)?.mcpServers).toEqual([
      {
        type: "http",
        name: "infinitary",
        url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/),
        headers: [{ name: "Authorization", value: "(present)" }],
      },
    ]);
    expect(run.log()).toContainEqual({
      method: "session/set_config_option",
      params: expect.objectContaining({ configId: "model", value: OPUS.id }),
    });
    expect(session.modelRef()).toEqual({ provider: CURSOR_AGENT_PROVIDER_ID, id: OPUS.id });

    await session.prompt("Run the tests and note the result.");
    expect(session.isStreaming()).toBe(false);

    // The program reached the app's own tool, which ran and answered, on a
    // grant for that one call: a remembered one would leave a rule behind.
    expect(run.log()).toContainEqual({ listedTools: ["note_progress"] });
    expect(run.log()).toContainEqual({
      toolResult: { content: [{ type: "text", text: "Noted: Tests pass" }] },
    });
    expect(run.log()).toContainEqual({
      permission: { outcome: { outcome: "selected", optionId: "allow-once" } },
    });

    const types = run.events.map((event) => event.type);
    expect(types.slice(types.indexOf("request_started"))).toEqual([
      "request_started",
      "model_served",
      "input_read",
      "thinking_delta",
      "tool_start",
      "tool_end",
      "request_started",
      "tool_start",
      "tool_end",
      "request_started",
      "assistant_delta",
      "turn_end",
      "turn_closed",
    ]);
    expect(run.events).toContainEqual(
      expect.objectContaining({ type: "tool_start", toolName: "note_progress" }),
    );
    // The program counts the cache's reads and writes inside its input.
    expect(run.events).toContainEqual({
      type: "turn_end",
      taskId: "task-1",
      usage: { input: 6, output: 359, cacheRead: 32141, cacheWrite: 32490, reasoning: 0 },
    });
    expect(run.events.at(-1)).toEqual({ type: "turn_closed", text: "Done: the tests pass." });

    // The instructions arrive at the head of the first prompt only.
    await session.prompt("Carry on.");
    const [first, second] = run.prompts();
    expect(first?.[0]).toContain("You are a crewmate on the print shop project.");
    expect(first?.[1]).toBe("Run the tests and note the result.");
    expect(second).toEqual(["Carry on."]);

    // The app's record reads through the one reader as a Pi session does.
    const path = session.recordPath();
    if (!path) throw new Error("no record");
    const read = readSession(path);
    expect(read.dialect).toBe("pi");
    expect(read.sessionId).toBe(session.sessionId);
    expect(sessionToolCalls(read.text, "pi").map((call) => [call.name, call.arguments])).toEqual([
      ["search_tool", { query: "infinitary__note_progress" }],
      ["note_progress", { text: "Tests pass" }],
    ]);
    expect(sessionAssistantLines(read.text, "pi").flatMap((line) => line.texts)).toEqual([
      "Done: the tests pass.",
      "Second turn.",
    ]);
  });

  it("serves the Web search list as saved: one row on lists the app's routed web_search, every row off lists none, and either way the program's own search and fetch are off", async () => {
    // docs/web-search.md, "What a crewmate session is served": the program's
    // own search follows no row of the list, and the routed one follows it.
    const choice: WebSearchChoice = { codex: false, claude: false, exa: true };
    const searched: string[] = [];
    const service = new HomeWebSearch({
      choice: () => choice,
      connected: () => false,
      models: () => ({}),
      rows: {
        exa: async (_caller, query) => {
          searched.push(query);
          return {
            searched: true,
            sources: [
              {
                title: "Print shop hours",
                url: "https://printshop.example/hours",
                excerpt: "Open Monday to Saturday, 9 to 6.",
              },
            ],
          };
        },
      },
      recordUsage: () => {},
    });
    const run = setUp({
      models: [AUTO, OPUS],
      currentModel: AUTO.id,
      turns: [
        [
          { tool: { name: "web_search", args: { query: "print shop opening hours" } } },
          { say: "Searched." },
        ],
        [{ tool: { name: "note_progress", args: { text: "No search" } } }, { say: "Noted." }],
      ],
    });
    // The crewmate's callbacks less its search ones, which come from the list alone.
    const {
      onWebSearch: _search,
      providerSearch: _own,
      webSearchChoice: _choice,
      onWebSearchUsage: _usage,
      ...delegate
    } = crewmateToolDelegate();
    const binding = { backend: "cursor-agent", accountId: "acct_cursor" } as const;
    const paths = appPathsFor(scratchDir("infinitary-cursor-search-app-"));
    // What the crew opens a session with now, from the list as saved.
    const served = (): Partial<SessionSpec> => {
      const crewmate = {
        ...delegate,
        taskId: "task-1",
        machineId: LOCAL_MACHINE_ID,
        cwd: run.cwd,
        model: { provider: CURSOR_AGENT_PROVIDER_ID, id: OPUS.id },
      };
      const spec = crewmateSessionSpec(
        paths,
        { ...crewmate, ...crewWebSearch({ webSearch: service }, "task-1", crewmate, binding) },
        binding,
      );
      return {
        tools: spec.tools,
        ...(spec.providerSearch !== undefined ? { providerSearch: spec.providerSearch } : {}),
      };
    };

    const listed = await run.start(undefined, served());
    await listed.prompt("Find the print shop's opening hours.");
    choice.exa = false;
    const none = await run.start(undefined, served());
    await none.prompt("Note that there is no search.");

    expect(run.starts().map((entry) => entry.args)).toEqual([
      ["inspect", "--json"],
      ["--disable-web-search", "agent", "--no-leader", "stdio"],
      ["inspect", "--json"],
      ["--disable-web-search", "agent", "--no-leader", "stdio"],
    ]);
    const lists = run
      .log()
      .flatMap((entry) =>
        Array.isArray(entry.listedTools) ? [entry.listedTools as string[]] : [],
      );
    expect(lists).toHaveLength(2);
    expect(lists[0]).toContain("web_search");
    expect(lists[1]).toEqual(lists[0]?.filter((name) => name !== "web_search"));
    expect(searched).toEqual(["print shop opening hours"]);
    const answered = run.log().find((entry) => entry.toolResult !== undefined)?.toolResult as
      | { content: { text: string }[] }
      | undefined;
    expect(answered?.content[0]?.text).toContain(
      'web_search "print shop opening hours" with Exa Free: 1 page.',
    );
    expect(answered?.content[0]?.text).toContain("https://printshop.example/hours");
  });

  it("refuses a call of the app's tools that lacks the session's key, before any tool runs", async () => {
    const run = setUp({});
    const ran: string[] = [];
    const counted = boundTool({
      name: "note_progress",
      label: "Note progress",
      description: "Put one line on the task's timeline.",
      parameters: Type.Object({ text: Type.String() }),
      run: ({ text }) => {
        ran.push(text);
        return { text: `Noted: ${text}` };
      },
    });
    await run.start(undefined, { tools: [counted] });
    const created = run.log().find((entry) => entry.method === "session/new");
    const url = (created?.params as { mcpServers?: { url: string }[] } | undefined)?.mcpServers?.[0]
      ?.url;
    if (!url) throw new Error("the program was given no tool server");
    const call = (authorization?: string) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "note_progress", arguments: { text: "Not the program" } },
        }),
      });
    expect((await call()).status).toBe(403);
    expect((await call("Bearer not-this-session-key")).status).toBe(403);
    expect(ran).toEqual([]);
  });

  it("reopens its own conversation by its prefixed token, serving the instructions again", async () => {
    const run = setUp({
      models: [AUTO, OPUS],
      currentModel: OPUS.id,
      turns: [[{ say: "First." }], [{ say: "Again." }]],
    });
    const first = await run.start();
    await first.prompt("Start.");
    const token = crewmateResumeToken(first.resume());
    expect(token).toBe(`cursor-agent:${first.sessionId}`);
    first.dispose();
    await first.closed();

    const resume = crewmateResume(token, "cursor-agent");
    expect(resume).toEqual({ backend: "cursor-agent", sessionId: first.sessionId });
    const second = await run.start(resume);
    expect(second.sessionId).toBe(first.sessionId);
    expect(run.log().filter((entry) => entry.method === "session/new")).toHaveLength(1);
    expect(run.log()).toContainEqual({
      method: "session/resume",
      params: expect.objectContaining({ sessionId: first.sessionId }),
    });
    await second.prompt("Go on.");
    expect(run.prompts()[1]?.[0]).toContain("You are a crewmate on the print shop project.");
    expect(run.prompts()[1]?.[1]).toBe("Go on.");
  });

  it("stops a turn on request with the protocol's cancel, and reports a stop's words as its failure", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      turns: [
        [{ say: "Working on it." }, { wait: "cancel" }],
        [{ say: "Working again." }, { wait: "cancel" }],
      ],
    });
    const session = await run.start();
    const plain = session.prompt("Do the long thing.");
    await vi.waitFor(() => expect(run.events.map((e) => e.type)).toContain("assistant_delta"));
    await session.abort();
    await plain;
    expect(run.log()).toContainEqual({
      method: "session/cancel",
      params: { sessionId: session.sessionId },
    });
    expect(run.events.map((event) => event.type)).not.toContain("turn_failed");

    const capped = session.prompt("Do it again.");
    await vi.waitFor(() =>
      expect(run.events.filter((e) => e.type === "assistant_delta")).toHaveLength(2),
    );
    await session.abort("The turn reached its limit of 40 model requests.");
    await capped;
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "task-1",
      error: "The turn reached its limit of 40 model requests.",
    });
  });

  it("ends a stopped turn as stopped when the program has to be closed, or answers the stop as done", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      turns: [
        [{ say: "Not listening." }, { wait: "forever" }],
        [{ say: "Nearly there." }, { wait: "cancel", answer: "end_turn" }],
      ],
    });
    const session = await run.start();
    const ignored = session.prompt("Do the long thing.");
    await vi.waitFor(() => expect(run.events.map((e) => e.type)).toContain("assistant_delta"));
    await session.abort();
    await ignored;
    const raced = session.prompt("Do it again.");
    await vi.waitFor(() =>
      expect(run.events.filter((e) => e.type === "assistant_delta")).toHaveLength(2),
    );
    await session.abort();
    await raced;
    expect(run.events.map((event) => event.type)).not.toContain("turn_failed");
    expect(recordStops(session)).toEqual(["aborted", "aborted"]);
    // The ignored stop closed the program, so the second turn reopened the conversation.
    expect(run.log().filter((entry) => entry.method === "session/resume")).toHaveLength(1);
  }, 15_000);

  it("ends a turn stopped while the program reopens its conversation at once, and keeps for the account a sign-in the reopening then finds gone", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      inspectWait: { from: 2, until: "inspect-answers" },
      turns: [[{ say: "Half way." }, { exit: 1 }]],
    });
    const session = await run.start();
    await session.prompt("Start.");
    const stopped = session.prompt("Go on.");
    // The reopening program is still saying what it would load.
    await vi.waitFor(() =>
      expect(run.starts().map((entry) => entry.args)).toEqual([
        ["inspect", "--json"],
        ["agent", "--no-leader", "stdio"],
        ["inspect", "--json"],
      ]),
    );
    await session.abort();
    await stopped;
    expect(session.isStreaming()).toBe(false);
    expect(run.events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
    expect(run.events.at(-1)).toEqual({ type: "turn_closed" });

    rmSync(join(run.accountHome, ".grok", "auth.json"));
    writeFileSync(join(run.cwd, "..", "inspect-answers"), "");
    await vi.waitFor(
      () => expect(run.cutOffs).toEqual([["acct_cursor", { class: "signed_out" }]]),
      { timeout: 4_000, interval: 50 },
    );
    expect(run.prompts()).toHaveLength(1);
  });

  it("ends a turn whose program exits, then reopens the same conversation on the next prompt", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      turns: [[{ say: "Half way." }, { exit: 1 }], [{ say: "Back again." }]],
    });
    const session = await run.start();
    const id = session.sessionId;
    await session.prompt("Start.");
    expect(run.events).toContainEqual(expect.objectContaining({ type: "turn_failed" }));
    await session.prompt("Go on.");
    expect(session.sessionId).toBe(id);
    expect(run.log()).toContainEqual({
      method: "session/resume",
      params: expect.objectContaining({ sessionId: id }),
    });
    expect(run.events.at(-1)).toEqual({ type: "turn_closed", text: "Back again." });
  });

  it("sends no work when the program cannot reopen its own conversation after exiting, leaving a new one to the task's restart", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      forgetsOnExit: true,
      turns: [[{ say: "Half way." }, { exit: 1 }], [{ say: "A fresh start." }]],
    });
    const session = await run.start();
    const id = session.sessionId;
    await session.prompt("Start.");
    await session.prompt("Go on.");
    expect(run.events.at(-3)).toEqual({
      type: "turn_failed",
      taskId: "task-1",
      error: CURSOR_AGENT_WORDS.notReopened,
    });
    expect(session.sessionId).toBe(id);
    expect(run.log()).toContainEqual({
      method: "session/resume",
      params: expect.objectContaining({ sessionId: id }),
    });
    expect(run.log().filter((entry) => entry.method === "session/new")).toHaveLength(1);
    expect(run.prompts()).toHaveLength(1);

    // The task's restart opens from the recorded token and may start anew:
    // its owner reads the changed token and carries the earlier one over.
    const restarted = await run.start(session.resume());
    expect(restarted.sessionId).not.toBe(id);
  });

  it("keeps a steer for the next turn, never sending it into the running one", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      turns: [[{ say: "Busy." }, { wait: "cancel" }]],
    });
    const session = await run.start();
    // The crew holds a steer for this profile's sessions and sends it as the next turn.
    expect(session.controlProfile.steer).toBe("followup-queue");
    const turn = session.prompt("Start.");
    await vi.waitFor(() => expect(run.events.map((e) => e.type)).toContain("assistant_delta"));
    await session.steer("Also update the changelog.");
    await session.abort();
    await turn;
    expect(session.takeUndeliveredSteers()).toEqual(["Also update the changelog."]);
    expect(run.prompts().flat().join("\n")).not.toContain("changelog");
  });

  it("gives the account the models the program offered, without the program's own choice", async () => {
    const offers = new CursorAgentOffers();
    const run = setUp(
      { models: [AUTO, OPUS, SOL], currentModel: AUTO.id, turns: [] },
      { offers, model: SOL.id },
    );
    await run.start();
    await expect(offers.reader()({ accountId: "acct_cursor" } as never)).resolves.toEqual({
      status: "ok",
      models: [OPUS, SOL],
    });
  });

  it("opens no conversation when it is stopped while the program's answer opening one is on its way", async () => {
    const stopping = new AbortController();
    const offers = new CursorAgentOffers();
    const run = setUp(
      { models: [AUTO, OPUS, SOL], currentModel: OPUS.id, opensLate: true, turns: [] },
      {
        offers,
        stopOpening: stopping.signal,
        // Stopped once the request has gone: the observer sees it just before it is written.
        observe: (seen) => {
          if ("to" in seen && seen.to.method === "session/new") setTimeout(() => stopping.abort());
        },
      },
    );
    await expect(run.start()).rejects.toThrow(CURSOR_AGENT_WORDS.ended);
    // The program opened a conversation as it was being closed, and the
    // session took nothing of it: no model offered to the account, no record.
    expect(run.log().filter((entry) => entry.created)).toHaveLength(1);
    await expect(offers.reader()({ accountId: "acct_cursor" } as never)).resolves.not.toMatchObject(
      { status: "ok" },
    );
    expect(existsSync(run.recordDir) ? readdirSync(run.recordDir) : []).toEqual([]);
  });

  it("leaves no record and hands back no session when its owner stops it on hearing the models offered", async () => {
    const stopping = new AbortController();
    const run = setUp(
      { models: [AUTO, OPUS, SOL], currentModel: OPUS.id, turns: [] },
      { stopOpening: stopping.signal, onOffered: () => stopping.abort() },
    );
    await expect(run.start()).rejects.toThrow(CURSOR_AGENT_WORDS.ended);
    expect(run.log().filter((entry) => entry.created)).toHaveLength(1);
    expect(existsSync(run.recordDir) ? readdirSync(run.recordDir) : []).toEqual([]);
  });

  it("refuses a model the program does not offer, and sends no prompt when it keeps another model", async () => {
    const missing = setUp(
      { models: [AUTO, OPUS], currentModel: OPUS.id, turns: [] },
      { model: "claude-opus-9" },
    );
    await expect(missing.start()).rejects.toThrow(CURSOR_AGENT_WORDS.notOffered("claude-opus-9"));

    const kept = setUp(
      { models: [AUTO, OPUS, SOL], currentModel: OPUS.id, ignoreModelSets: true, turns: [] },
      { model: SOL.id },
    );
    await expect(kept.start()).rejects.toThrow(CURSOR_AGENT_WORDS.unconfirmed(SOL.id));
    expect(kept.log().some((entry) => entry.method === "session/prompt")).toBe(false);
  });

  it("refuses to start when the program would load anything from outside the working copy", async () => {
    const outside = setUp({ inspect: "outside", turns: [] });
    const refusal = await outside.start().then(
      () => undefined,
      (error: Error) => error.message,
    );
    expect(refusal).toBe(
      CURSOR_AGENT_WORDS.notIsolated([
        join(outside.cwd, "..", "person", ".claude", "Claude.md"),
        join(outside.cwd, "..", "person", ".agents", "skills", "demo", "SKILL.md"),
        join(outside.cwd, "..", "person", ".claude.json"),
      ]),
    );
    // It never started the program's conversation mode.
    expect(outside.starts().map((entry) => entry.args)).toEqual([["inspect", "--json"]]);

    const servers = setUp({ ownServers: [{ name: "github" }], turns: [] });
    await expect(servers.start()).rejects.toThrow(CURSOR_AGENT_WORDS.notIsolated(["“github”"]));
    expect(servers.log().some((entry) => entry.method === "session/new")).toBe(false);

    for (const inspect of [{ exit: 2 }, { text: "Loaded cached credentials." }, { report: {} }]) {
      const unchecked = setUp({ inspect, turns: [] });
      await expect(unchecked.start()).rejects.toThrow(CURSOR_AGENT_WORDS.unchecked);
      expect(unchecked.starts().map((entry) => entry.args)).toEqual([["inspect", "--json"]]);
    }
  });

  it("refuses to start when the program says nothing in time, without waiting for a process it started", async () => {
    const run = setUp({ inspect: { hold: true }, turns: [] }, { isolationWaitMs: 300 });
    await expect(run.start()).rejects.toThrow(CURSOR_AGENT_WORDS.unchecked);
    // The process holding the program's output open has not let go yet.
    expect(run.log()).not.toContainEqual({ released: true });
    expect(run.starts().map((entry) => entry.args)).toEqual([["inspect", "--json"]]);
    const holder = run.log().find((entry) => typeof entry.holder === "number")?.holder as number;
    process.kill(holder, "SIGKILL");
    await vi.waitFor(() => expect(() => process.kill(holder, 0)).toThrow());
  });

  it("says plainly when the program is signed out, too old or cannot reach the app's tools", async () => {
    const signedOut = setUp({ turns: [] }, { signedIn: false });
    await expect(signedOut.start()).rejects.toThrow(CURSOR_AGENT_WORDS.signedOut);
    expect(signedOut.cutOffs).toEqual([["acct_cursor", { class: "signed_out" }]]);
    expect(signedOut.starts()).toEqual([]);

    const old = setUp({ version: "2.0.12", turns: [] });
    await expect(old.start()).rejects.toThrow(CURSOR_AGENT_WORDS.old);
    const noAgent = setUp({ noAgentMode: true, turns: [] });
    await expect(noAgent.start()).rejects.toThrow(CURSOR_AGENT_WORDS.old);
    const noHttp = setUp({ mcpHttp: false, turns: [] });
    await expect(noHttp.start()).rejects.toThrow(CURSOR_AGENT_WORDS.noTools);
  });

  // Intent: docs/audit-stream.md, "Shell commands" - every harness sends
  // each command its agent asked for, and no broadcast event carries one.
  it("hears each shell command the program runs for the agent, with how it ended, for the audit stream alone", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      turns: [
        [
          { shell: { command: "git status --short", output: " M menu.txt\n" } },
          { shell: { command: "pnpm test", output: "1 failed\n", code: 3 } },
          { say: "One test fails." },
        ],
      ],
    });
    const session = await run.start();
    const heard: ShellAuditBody[] = [];
    session.shellCommands?.((body) => heard.push(body));
    await session.prompt("Check the tree and run the tests.");
    expect(heard).toEqual([
      {
        name: "shell.command",
        callId: expect.any(String),
        command: "git status --short",
        folder: ".",
        success: true,
        exitCode: 0,
        durationMs: expect.any(Number),
      },
      {
        name: "shell.command",
        callId: expect.any(String),
        command: "pnpm test",
        folder: ".",
        success: false,
        exitCode: 3,
        durationMs: expect.any(Number),
      },
    ]);
    expect(
      new Set(heard.map((body) => (body.name === "shell.command" ? body.callId : ""))).size,
    ).toBe(2);
    expect(JSON.stringify(run.events)).not.toContain("pnpm test");
  });

  // Intent: docs/audit-stream.md, "Shell commands" - a command still open
  // when the session closes is reported then, without a duration and as not
  // successful, read from the update the program sends before its
  // permission question.
  it("reports a shell command still running when the session closes, as not successful and with no duration", async () => {
    const run = setUp({
      currentModel: OPUS.id,
      models: [AUTO, OPUS],
      turns: [
        [{ shell: { command: "pnpm dev", description: "Start the dev server", hang: true } }],
      ],
    });
    const session = await run.start();
    const heard: ShellAuditBody[] = [];
    session.shellCommands?.((body) => heard.push(body));
    const turn = session.prompt("Start the dev server.").catch(() => undefined);
    await vi.waitFor(() =>
      expect(run.log()).toContainEqual({
        permission: { outcome: { outcome: "selected", optionId: "allow-once" } },
      }),
    );
    expect(heard).toEqual([]);
    session.dispose();
    await session.closed();
    await turn;
    expect(heard).toEqual([
      {
        name: "shell.command",
        callId: expect.any(String),
        command: "pnpm dev",
        description: "Start the dev server",
        folder: ".",
        success: false,
      },
    ]);
  });

  // Intent: docs/managed-policy.md, disableRepositorySkills - the program
  // loads a working copy's own skills itself, so the policy starts none.
  it("starts no crewmate while an administrator's policy turns off a project's own skills", async () => {
    const run = setUp({ turns: [] });
    const refused = run.start(undefined, { noRepositorySkills: true });
    await expect(refused).rejects.toBeInstanceOf(PolicyLocked);
    await expect(refused).rejects.toMatchObject({ key: "disableRepositorySkills" });
    await expect(refused).rejects.toThrow(
      "Your organization turned off project skills, and Grok Build loads a project's own skills itself, so it starts no crewmate on this computer. Claude models and the other providers' models still run.",
    );
    expect(run.launches).toEqual([]);
  });

  it("refuses an unsafe data reader, another computer, the one-shot roles and another backend before the program starts", async () => {
    const run = setUp({ turns: [] });
    await expect(run.start(undefined, { fenced: true } as Partial<SessionSpec>)).rejects.toThrow(
      CURSOR_AGENT_WORDS.noReader,
    );
    await expect(run.start(undefined, { machine: "computer-2" })).rejects.toThrow(
      "A Cursor session cannot run on machine computer-2.",
    );
    await expect(run.start(undefined, { builtins: "none" })).rejects.toThrow(
      CURSOR_AGENT_WORDS.noOneShot,
    );
    await expect(
      run.start(undefined, { binding: { backend: "antigravity", accountId: "acct_cursor" } }),
    ).rejects.toThrow("The Cursor backend cannot open a antigravity session.");
    expect(run.launches).toEqual([]);
  });
});

/**
 * Intent: outside request #379 (`docs/cursor-agent-client.md`) - a crewmate's
 * commands keep the person's own git and ssh settings while the program
 * runs in the account's folder. Grok Build 2.0.15 starts each command in
 * the shell `SHELL` names, as a login and interactive shell, with the
 * account's folder as its home, so the account's shell is run here the
 * same way, with a real zsh or bash, from a scratch home standing for the
 * person's, and none of the runner's own startup files.
 */
describe("the shell a Cursor crewmate's commands run in", () => {
  const sh = process.platform === "win32" ? undefined : ["/bin/zsh", "/bin/bash"].find(existsSync);

  it.skipIf(!sh)(
    "gives each command the person's home, shell and login files, whatever home the program starts it with",
    () => {
      const root = scratchDir("cursor-account-shell-");
      const accountHome = join(root, "vault", "acct", "home");
      // A Mac account's name can hold a space and an apostrophe.
      const personHome = join(root, "Users", "Ada O'Brien");
      mkdirSync(personHome, { recursive: true });
      mkdirSync(accountHome, { recursive: true });
      // Each login file says whose it is; the account's would leave a mark,
      // and so would the runner's own, in its home and every shell's startup
      // root: zsh reads ZDOTDIR ahead of HOME, bash the file BASH_ENV names
      // and sh the one ENV names.
      const runner = join(root, "runner");
      mkdirSync(runner);
      const reached = join(root, "account-login-file-ran");
      const runnerReached = join(root, "runner-startup-file-ran");
      for (const file of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".profile"]) {
        writeFileSync(join(personHome, file), "PERSON_LOGIN=read; export PERSON_LOGIN\n");
        writeFileSync(join(accountHome, file), `: > '${reached}'\n`);
        writeFileSync(join(runner, file), `: > '${runnerReached}'\n`);
      }
      vi.stubEnv("HOME", runner);
      vi.stubEnv("ZDOTDIR", runner);
      vi.stubEnv("BASH_ENV", join(runner, ".profile"));
      vi.stubEnv("ENV", join(runner, ".profile"));
      // The person's environment names their home and no startup root of its own.
      const person: NodeJS.ProcessEnv = { ...hostEnv(), HOME: personHome, SHELL: sh };
      for (const name of ["ZDOTDIR", "BASH_ENV", "ENV"]) delete person[name];
      const shell = ensureCursorAgentShell(accountHome, person, process.platform);
      const launch = { ...cursorAgentEnv(person, accountHome, process.platform), SHELL: shell };
      // The program picks a shell by the name SHELL ends in.
      expect(basename(shell ?? "")).toBe(basename(sh ?? ""));
      const ran = spawnSync(
        shell ?? "",
        ["-l", "-i", "-c", 'printf "<%s|%s|%s>" "$HOME" "$SHELL" "$PERSON_LOGIN"'],
        { cwd: accountHome, env: launch, encoding: "utf8" },
      );
      expect(ran.stdout.match(/<[^>]*>/)?.[0]).toBe(`<${personHome}|${sh}|read>`);
      expect(existsSync(reached)).toBe(false);
      expect(existsSync(runnerReached)).toBe(false);
    },
  );
});
