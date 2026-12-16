/**
 * A scripted stand-in for Grok Build, Cursor's agent program (`grok`), for
 * the Cursor backend's tests (outside request #379), so they use no real
 * Cursor sign-in. It plays the
 * four commands the app runs, with the shapes the installed 2.0.13 and
 * 2.0.15 gave in the program check, and a shell command of its own in the
 * shape 2.0.15 gave one in a live turn:
 *
 * - `login`: prints Cursor's sign-in page on stderr, then exits, or waits
 *   to be stopped; on success it saves a sign-in in its own folder
 *   (`$GROK_HOME/auth.json`), as the program does. Asked to stop, it may
 *   print more words, then ends, ignores the ask, or saves a sign-in and
 *   exits 0 as the scenario says.
 * - `logout`: removes that file, or hangs as the scenario says.
 * - `inspect --json`: what it would load, as the scenario says, at once or
 *   once the test lets it answer.
 * - `agent --no-leader stdio`: the Agent Client Protocol on its stdin and
 *   stdout, one JSON-RPC message per line. Opening a conversation, it lists
 *   the tools it runs itself, less its web search and fetch when started
 *   with `--disable-web-search`. A call of one of the app's tools
 *   comes wrapped in its own `use_tool`, named `<server>__<tool>`, asks
 *   permission first, then reaches the tool server the client named over
 *   loopback HTTP; a prompt's answer carries its usage in `_meta.usage`,
 *   whose input counts the cache's reads and writes.
 *
 * Without a saved sign-in in its own folder, a conversation is refused with
 * the protocol's sign-in error, as the program refuses one. Started with no
 * `GROK_HOME`, it refuses to start at all, so it never reaches a real sign-in.
 *
 * Everything it is started with and receives goes to a log, one JSON line
 * each, so a test reads what the client sent: its process id, its
 * arguments, its working folder, the home folders it was given and the names of any variable of
 * the program's own, xAI's or Cursor's it was left; the tool server's key is
 * logged only as present.
 *
 *   node tests/helpers/grokStandIn.ts <scenario.json> <log.jsonl> <grok arguments...>
 */

import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type GrokStep =
  | { say: string }
  | { think: string }
  /** A call of one of the app's tools, by its own name, wrapped as the program wraps it. */
  | { tool: { name: string; args: unknown } }
  /** The program's own tool search, which it may run before calling a tool it keeps behind it. */
  | { search: string }
  /**
   * A shell command of the program's own, in the shape 2.0.15 gave one in a
   * live turn (`kind: execute`, named on the first update only in
   * `_meta["x.ai/tool"]`, then an update with `kind: execute` and the
   * `Bash` input, `description` included where given, before the permission
   * question, which names it in `_meta` again and offers the four answers; the command in `rawInput.command`, how it ended in
   * `rawOutput`'s `exit_code` and `signal`), asking permission first, then
   * answering `output` as its text and `code` (0 when unset) as its exit,
   * with `hang` never finishing, or with `run` what the
   * command printed and how it ended, run as 2.0.15 runs its commands: by
   * the shell `SHELL` names, as a login and interactive shell, in the
   * stand-in's own folder and environment. A command that exits with
   * anything but 0, or is ended by a signal, is answered `failed`, a status
   * no live turn has shown for a command.
   */
  | {
      shell: { command: string; description?: string } & (
        | { output: string; code?: number }
        | { run: true }
        | { hang: true }
      );
    }
  /** Waits for a cancel, then answers the prompt with `answer` (`cancelled` when unset). */
  | { wait: "cancel"; answer?: string }
  /** Never answers the prompt, a cancel included. */
  | { wait: "forever" }
  | { exit: number }
  | { stop: string }
  /** The prompt answer's `_meta.usage`, in the program's own fields. */
  | { usage: Record<string, number> };

export type GrokCommandPlay = {
  stdout?: string;
  stderr?: string;
  /** Waits for a stop (`hang()`). */
  hang?: boolean;
  exit?: number;
  /** `login`: saves a sign-in when it exits 0 (true when unset). */
  saveSignIn?: boolean;
  /** Asked to stop (SIGTERM): ends (unset), keeps running, or saves a sign-in and exits 0. */
  onStop?: "ignore" | "finish";
  /** Printed on standard error when asked to stop, before `onStop` acts. */
  stopWords?: string;
};

export type GrokScenario = {
  /** The version `initialize` names in `_meta.agentVersion`; 2.0.15 when unset. */
  version?: string;
  /** An older program with no `agent` command: it exits at once with an error. */
  noAgentMode?: boolean;
  login?: GrokCommandPlay;
  logout?: GrokCommandPlay;
  /**
   * `inspect --json`: the report it prints (`report`), or a run that exits
   * with a code and no report, or prints words that are not JSON.
   */
  inspect?: {
    report?: unknown;
    exit?: number;
    text?: string;
    /**
     * Never answers, and starts a process, logged as `{ holder: <pid> }`,
     * that keeps its output open for five seconds, then logs
     * `{ released: true }`.
     */
    hold?: boolean;
  };
  /**
   * From its `from`-th run on (1 for the first), `inspect` answers only once
   * the file `until`, beside the scenario, exists: a minute at most.
   */
  inspectWait?: { from: number; until: string };
  /** The MCP servers `initialize` says it loaded on its own (`_meta.mcpServers`), as the program gives them, a list or not. */
  ownServers?: unknown;
  /** MCP over HTTP; true when unset, as the program says. */
  mcpHttp?: boolean;
  models?: { id: string; name: string }[];
  currentModel?: string;
  /** Answers every model change as done while keeping its current model. */
  ignoreModelSets?: boolean;
  /** Reopens only a conversation this process opened, as a program that lost them. */
  forgetsOnExit?: boolean;
  /** Never answers `session/new`, as a program stuck opening a conversation. */
  neverOpens?: boolean;
  /**
   * Answers `session/new` only once its input has closed: an answer already
   * on its way as the program was asked to end.
   */
  opensLate?: boolean;
  /** Each prompt's steps, in order across every process the log holds; none for a sign-in's run. */
  turns?: GrokStep[][];
};

type Message = { id?: number | string; method?: string; params?: Record<string, unknown> };
type Http = { type: string; name: string; url: string; headers: { name: string; value: string }[] };

const [scenarioPath, logPath, ...args] = process.argv.slice(2);
if (!scenarioPath || !logPath) throw new Error("usage: grokStandIn.ts <scenario> <log> ...");
const scenario = JSON.parse(readFileSync(scenarioPath, "utf8")) as GrokScenario;
// Never the person's own `$HOME/.grok`: its login and logout write and
// delete a sign-in there, so a run that names no folder of its own is refused.
const grokHome: string = process.env.GROK_HOME || noGrokHome();
function noGrokHome(): never {
  process.stderr.write("grokStandIn: GROK_HOME is unset, so it starts nothing.\n");
  process.exit(2);
}
const tokenPath = join(grokHome, "auth.json");

function log(entry: Record<string, unknown>): void {
  appendFileSync(logPath as string, `${JSON.stringify(entry)}\n`);
}

function logged(): Record<string, unknown>[] {
  return readFileSync(logPath as string, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

log({
  pid: process.pid,
  args,
  cwd: process.cwd(),
  env: {
    HOME: process.env.HOME ?? null,
    GROK_HOME: process.env.GROK_HOME ?? null,
    USERPROFILE: process.env.USERPROFILE ?? null,
    BROWSER: process.env.BROWSER ?? null,
    GROK_DISABLE_AUTOUPDATER: process.env.GROK_DISABLE_AUTOUPDATER ?? null,
    SHELL: process.env.SHELL ?? null,
    leaked: Object.keys(process.env).filter(
      (name) =>
        /^(GROK_|XAI_|CURSOR_)/i.test(name) &&
        name !== "GROK_HOME" &&
        name !== "GROK_DISABLE_AUTOUPDATER",
    ),
  },
});

const command = args.find((arg) => !arg.startsWith("-"));
if (command === "login") playLogin(scenario.login ?? {});
else if (command === "logout") playLogout(scenario.logout ?? {});
else if (command === "inspect") playInspect();
else if (command === "agent" && !scenario.noAgentMode && args.includes("stdio")) speak();
else {
  process.stderr.write(`error: unrecognized subcommand '${command ?? ""}'\n`);
  process.exit(2);
}

function saveSignIn(): void {
  mkdirSync(grokHome, { recursive: true });
  writeFileSync(tokenPath, JSON.stringify({ standIn: true }), { mode: 0o600 });
}

function onStop(play: GrokCommandPlay): void {
  process.on("SIGTERM", () => {
    log({ stopped: true });
    if (play.stopWords) process.stderr.write(play.stopWords);
    if (play.onStop === "ignore") return;
    if (play.onStop === "finish") {
      saveSignIn();
      process.exit(0);
    }
    process.exit(143);
  });
}

/**
 * Waits to be stopped, for a minute at most: far past any test's deadline,
 * and short enough that a client whose stop is broken leaves no program
 * behind.
 */
function hang(): void {
  setTimeout(() => process.exit(124), 60_000);
}

function playLogout(play: GrokCommandPlay): void {
  onStop(play);
  if (play.hang) {
    hang();
    return;
  }
  rmSync(tokenPath, { force: true });
  process.exit(play.exit ?? 0);
}

function playLogin(play: GrokCommandPlay): void {
  onStop(play);
  if (play.stdout) process.stdout.write(play.stdout);
  if (play.stderr) process.stderr.write(play.stderr);
  if (play.hang) {
    hang();
    return;
  }
  const code = play.exit ?? 0;
  if (code === 0 && play.saveSignIn !== false) saveSignIn();
  process.exit(code);
}

function playInspect(): void {
  const play = scenario.inspect ?? {};
  if (play.hold) {
    const release = `require("node:fs").appendFileSync(${JSON.stringify(logPath)}, ${JSON.stringify(`${JSON.stringify({ released: true })}\n`)})`;
    const holder = spawn(process.execPath, ["-e", `setTimeout(() => ${release}, 5000)`], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    log({ holder: holder.pid });
    hang();
    return;
  }
  const answer = () => {
    if (play.text !== undefined) process.stdout.write(play.text);
    else if (play.report !== undefined) process.stdout.write(JSON.stringify(play.report));
    process.exit(play.exit ?? 0);
  };
  const runs = logged().filter(
    (entry) => Array.isArray(entry.args) && (entry.args as string[]).includes("inspect"),
  ).length;
  const wait = scenario.inspectWait;
  if (!wait || runs < wait.from) {
    answer();
    return;
  }
  const until = join(dirname(scenarioPath as string), wait.until);
  const since = Date.now();
  const poll = setInterval(() => {
    if (existsSync(until) || Date.now() - since > 60_000) {
      clearInterval(poll);
      answer();
    }
  }, 50);
}

// ---- agent stdio ---------------------------------------------------------------

/** The answer `opensLate` holds until the program's input closes. */
let answerOnClose: (() => void) | undefined;

function speak(): void {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    void handle(JSON.parse(line) as Message);
  });
  lines.on("close", () => {
    if (!answerOnClose) process.exit(0);
    answerOnClose();
  });
}

const models = scenario.models ?? [
  { id: "default", name: "Auto" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
];
let currentModel = scenario.currentModel ?? models[0]?.id ?? "default";

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

let nextId = 0;
const waiting = new Map<number, (result: unknown) => void>();
function ask(method: string, params: unknown): Promise<unknown> {
  const id = nextId++;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

function update(sessionId: string, body: Record<string, unknown>): void {
  send({ method: "session/update", params: { sessionId, update: body } });
}

/** The tools the installed 2.0.15 listed as its own as it opened a conversation. */
const OWN_TOOLS = [
  "run_terminal_command",
  "read_file",
  "search_replace",
  "list_dir",
  "grep",
  "todo_write",
  "spawn_subagent",
  "search_tool",
  "use_tool",
  "send_feedback",
  "write",
  "exit_plan_mode",
  "ask_user_question",
  "web_search",
  "image_gen",
  "image_edit",
  "image_to_video",
  "reference_to_video",
  "web_fetch",
  "Delete",
  "glob",
];
// Its help: "Disable web search and web fetch tools".
const ownTools = args.includes("--disable-web-search")
  ? OWN_TOOLS.filter((tool) => tool !== "web_search" && tool !== "web_fetch")
  : OWN_TOOLS;

function configOptions(): unknown[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: models.map((model) => ({ value: model.id, name: model.name })),
    },
    {
      id: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: "medium",
      options: ["low", "medium", "high"].map((level) => ({ value: level, name: level })),
    },
  ];
}

function redacted(params: Record<string, unknown> | undefined): unknown {
  if (!params || !Array.isArray(params.mcpServers)) return params;
  return {
    ...params,
    mcpServers: (params.mcpServers as Http[]).map((server) => ({
      ...server,
      headers: server.headers.map((header) => ({ name: header.name, value: "(present)" })),
    })),
  };
}

const servers = new Map<string, Http[]>();
const openedHere = new Set<string>();
let cancelled: (() => void) | undefined;
let promptCount = logged().filter((entry) => entry.method === "session/prompt").length;

async function callTool(server: Http, name: string, input: unknown) {
  const headers = Object.fromEntries(server.headers.map((header) => [header.name, header.value]));
  const client = new Client({ name: "grok-stand-in", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }),
  );
  try {
    const listed = await client.listTools();
    log({ listedTools: listed.tools.map((tool) => tool.name) });
    return (await client.callTool({ name, arguments: input as Record<string, unknown> })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
  } finally {
    await client.close();
  }
}

type ShellRun = { printed: string; code: number | null; signal: NodeJS.Signals | null };

/** What `command` printed and how it ended, run by the shell `SHELL` names as a login and interactive shell. */
function runShell(command: string): Promise<ShellRun> {
  const shell = process.env.SHELL;
  if (!shell) throw new Error("no SHELL to run a command in");
  return new Promise((done, fail) => {
    const run = spawn(shell, ["-l", "-i", "-c", command], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let printed = "";
    run.stdout.on("data", (chunk: Buffer) => {
      printed += chunk.toString("utf8");
    });
    run.on("error", fail);
    run.on("close", (code, signal) => done({ printed, code, signal }));
  });
}

async function runTurn(id: number | string, sessionId: string, steps: GrokStep[]): Promise<void> {
  let stopReason = "end_turn";
  let usage: Record<string, number> | undefined;
  let call = 0;
  for (const step of steps) {
    if ("say" in step) {
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: step.say },
      });
    } else if ("think" in step) {
      update(sessionId, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: step.think },
      });
    } else if ("search" in step) {
      const toolCallId = `toolu_${promptCount}_${call++}`;
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title: "search_tool",
        rawInput: { query: step.search },
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        kind: "other",
        status: "completed",
        title: `Search tools ${step.search}`,
        rawInput: { variant: "SearchTool", query: step.search },
        rawOutput: { type: "SearchTool", result_count: 1, content: "{}" },
      });
    } else if ("shell" in step) {
      const toolCallId = `toolu_${promptCount}_${call++}`;
      const rawInput = { command: step.shell.command };
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title: "run_terminal_command",
        rawInput,
        _meta: { "x.ai/tool": { name: "run_terminal_command", kind: "execute" } },
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        kind: "execute",
        title: step.shell.command,
        rawInput: {
          variant: "Bash",
          command: step.shell.command,
          ...(step.shell.description ? { description: step.shell.description } : {}),
          is_background: false,
        },
      });
      const answer = (await ask("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId,
          kind: "execute",
          title: `Execute \`${step.shell.command}\``,
          rawInput: { variant: "Bash", ...rawInput, is_background: false },
          _meta: { "x.ai/tool": { name: "run_terminal_command", kind: "execute" } },
        },
        options: [
          { optionId: "always-allow", name: "always allow", kind: "allow_always" },
          { optionId: "allow-once", name: "allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "reject once", kind: "reject_once" },
          { optionId: "reject-always", name: "reject always", kind: "reject_always" },
        ],
      })) as { outcome?: { optionId?: string } };
      log({ permission: answer });
      if (answer.outcome?.optionId === "allow-once" && "hang" in step.shell) {
        await new Promise<void>(() => {});
        return;
      }
      const ran: ShellRun | undefined =
        answer.outcome?.optionId !== "allow-once" || "hang" in step.shell
          ? undefined
          : "run" in step.shell
            ? await runShell(step.shell.command)
            : { printed: step.shell.output, code: step.shell.code ?? 0, signal: null };
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        kind: "execute",
        status: ran?.code === 0 && ran.signal === null ? "completed" : "failed",
        rawInput,
        ...(ran
          ? {
              rawOutput: {
                type: "Bash",
                output_for_prompt: ran.printed,
                exit_code: ran.code,
                signal: ran.signal,
                timed_out: false,
              },
            }
          : {}),
        content: ran ? [{ type: "content", content: { type: "text", text: ran.printed } }] : [],
      });
    } else if ("tool" in step) {
      const server = servers.get(sessionId)?.find((candidate) => candidate.type === "http");
      if (!server) throw new Error("no http tool server was named");
      const toolCallId = `toolu_${promptCount}_${call++}`;
      const toolName = `${server.name}__${step.tool.name}`;
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title: "use_tool",
        rawInput: { tool_name: toolName, tool_input: step.tool.args },
      });
      const rawInput = { variant: "MCPTool", tool_name: toolName, tool_input: step.tool.args };
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        kind: "other",
        title: toolName,
        locations: [],
        rawInput,
      });
      const answer = (await ask("session/request_permission", {
        sessionId,
        toolCall: { toolCallId, kind: "other", title: toolName, rawInput },
        options: [
          { optionId: "always-allow", name: "always allow", kind: "allow_always" },
          { optionId: "allow-once", name: "allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "reject once", kind: "reject_once" },
        ],
      })) as { outcome?: { optionId?: string } };
      log({ permission: answer });
      const allowed =
        answer.outcome?.optionId === "allow-once" || answer.outcome?.optionId === "always-allow";
      if (!allowed) {
        update(sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId,
          kind: "other",
          status: "failed",
          title: toolName,
          rawInput,
        });
        continue;
      }
      const result = await callTool(server, step.tool.name, step.tool.args);
      log({ toolResult: result });
      const text = (result.content ?? []).map((item) => item.text ?? "").join("\n");
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        kind: "other",
        status: result.isError ? "failed" : "completed",
        title: toolName,
        rawInput,
        rawOutput: {
          type: "MCP",
          tool_name: step.tool.name,
          server_name: server.name,
          output: result.isError ? { ErrorOutput: text } : { OkayOutput: text },
        },
      });
    } else if ("wait" in step) {
      if (step.wait === "forever") {
        await new Promise<void>(() => {});
        return;
      }
      await new Promise<void>((resolve) => {
        cancelled = resolve;
      });
      stopReason = step.answer ?? "cancelled";
      break;
    } else if ("exit" in step) {
      process.stderr.write("stand-in stopped on purpose\n");
      process.exit(step.exit);
    } else if ("stop" in step) {
      stopReason = step.stop;
    } else if ("usage" in step) {
      usage = step.usage;
    }
  }
  send({
    id,
    result: {
      stopReason,
      _meta: { sessionId, modelId: currentModel, ...(usage ? { usage } : {}) },
    },
  });
}

async function handle(message: Message): Promise<void> {
  if (message.method === undefined && message.id !== undefined) {
    const done = waiting.get(Number(message.id));
    waiting.delete(Number(message.id));
    done?.((message as { result?: unknown }).result);
    return;
  }
  const params = message.params ?? {};
  log({ method: message.method, params: redacted(params) });
  const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
  const signedIn = existsSync(tokenPath);
  switch (message.method) {
    case "initialize":
      send({
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            ...((scenario.mcpHttp ?? true) ? { mcpCapabilities: { http: true, sse: true } } : {}),
            sessionCapabilities: { list: {}, resume: {}, close: {} },
          },
          authMethods: [
            { id: "cached_token", name: "cached_token", description: "Cached token" },
            { id: "grok.com", name: "Cursor", description: "Sign in with Cursor" },
          ],
          _meta: {
            agentVersion: scenario.version ?? "2.0.15",
            mcpServers: scenario.ownServers ?? [],
          },
        },
      });
      return;
    case "session/new": {
      if (!signedIn) {
        send({ id: message.id, error: { code: -32000, message: "Authentication required" } });
        return;
      }
      if (scenario.neverOpens) return;
      const open = () => {
        const id = `standin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        servers.set(id, params.mcpServers as Http[]);
        openedHere.add(id);
        log({ created: id });
        send({ id: message.id, result: { sessionId: id, configOptions: configOptions() } });
        update(id, {
          sessionUpdate: "available_commands_update",
          availableCommands: [],
          _meta: { tools: ownTools },
        });
      };
      if (scenario.opensLate) answerOnClose = open;
      else open();
      return;
    }
    case "session/resume": {
      if (!signedIn) {
        send({ id: message.id, error: { code: -32000, message: "Authentication required" } });
        return;
      }
      const known = scenario.forgetsOnExit
        ? openedHere.has(sessionId)
        : logged().some((entry) => entry.created === sessionId);
      if (!known) {
        send({ id: message.id, error: { code: -32002, message: "Session not found" } });
        return;
      }
      servers.set(sessionId, params.mcpServers as Http[]);
      send({ id: message.id, result: { configOptions: configOptions() } });
      return;
    }
    case "session/set_config_option":
      if (params.configId === "model" && !scenario.ignoreModelSets) {
        currentModel = String(params.value);
      }
      send({ id: message.id, result: { configOptions: configOptions() } });
      return;
    case "session/prompt": {
      const steps = scenario.turns?.[promptCount] ?? [{ say: "Nothing more scripted." }];
      promptCount += 1;
      await runTurn(message.id as number, sessionId, steps);
      return;
    }
    case "session/cancel":
      cancelled?.();
      cancelled = undefined;
      return;
    default:
      if (message.id !== undefined) {
        send({ id: message.id, error: { code: -32601, message: "Method not found" } });
      }
  }
}
