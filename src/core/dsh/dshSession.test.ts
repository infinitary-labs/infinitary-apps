import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ActionGateAsk } from "../policy/gateCall";
import type { ModelSession, SessionEvent, SessionSpec } from "../session/session";
import { type BoundTool, boundTool } from "../session/tools";
import { readSession } from "../storage/sessionReader";
import { DSH_DISABLED_ROWS, dshPatchText } from "./dshPatch";
import { DSH_CONTROL_PROFILE, DshSession } from "./dshSession";
import { createDshSessionFactory } from "./session";

/**
 * A stand-in DSH SDK runtime: speaks the SDK JSON-RPC protocol over stdio
 * and, on `session/query`, streams a DSH turn. It reads the generated patch
 * it was handed (`--patch <file>`) and calls the `infinitary` tool server
 * named there over loopback HTTP (a real MCP `tools/list` and `tools/call`),
 * so the bridge is exercised end to end without a model.
 */
function fakeDshScript(logPath: string, rejectEffort = false): string {
  const dir = scratchDir("dsh-session-fake-");
  const script = join(dir, "fake-dsh.mjs");
  writeFileSync(
    script,
    `
import readline from "node:readline";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const patchArg = argv[argv.indexOf("--patch") + 1];
const patch = readFileSync(patchArg, "utf8");
const url = /url:\\s*"([^"]+)"/.exec(patch)?.[1];
const auth = /Authorization:\\s*"([^"]+)"/.exec(patch)?.[1];
const logPath = ${JSON.stringify(logPath)};
const writeLog = (entry) => writeFileSync(logPath, JSON.stringify(entry) + String.fromCharCode(10), { flag: "a" });
writeLog({ patchPath: patchArg });
let seq = 0;
let busy = false;
const followups = [];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const event = (sessionId, type, data) =>
  send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type, seq: ++seq, time: Date.now(), data } } });
const status = (sessionId, value) => send({ jsonrpc: "2.0", method: "session.status", params: { sessionId, status: value } });
async function mcp(name, args) {
  const list = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: auth }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const listed = await list.json();
  const call = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: auth }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }) });
  const answered = await call.json();
  return { listed: listed.result.tools.map((tool) => tool.name), answered: answered.result };
}
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    writeLog({ init: message.params });
    if (${rejectEffort ? "true" : "false"} && message.params.reasoningEffort !== undefined) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: 'provider "x" model "y" does not support reasoning effort "' + message.params.reasoningEffort + '"' } });
      return;
    }
    send({ jsonrpc: "2.0", id: message.id, result: { serverInfo: { name: "deepseek-harness-sdk-runtime", version: "0.0.1" } } });
    return;
  }
  if (message.method === "session/resume") {
    writeLog({ resumed: message.params });
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "session/query") {
    const sessionId = message.params.sessionId;
    const text = message.params.contentBlocks.filter((block) => block.type === "text").map((block) => block.text).join("");
    writeLog({ query: { sessionId, text } });
    send({ jsonrpc: "2.0", id: message.id, result: { kind: "prompt", messageId: "m1" } });
    if (busy) { followups.push(text); return; }
    busy = true;
    status(sessionId, "running");
    event(sessionId, "turn/start", { turn: 1 });
    event(sessionId, "user/message", { id: "u1", role: "user", content: [{ type: "text", text }], source: { kind: "user" } });
    const bash = text.startsWith("BASH");
    const toolName = bash ? "bash" : "note_progress";
    const toolArgs = bash ? { command: "echo hi" } : { text: "hello" };
    event(sessionId, "assistant/message", {
      turn: 1,
      step: 1,
      message: { id: "a1", role: "assistant", content: [{ type: "text", text: "Calling a tool." }, { type: "tool-call", id: "c1", name: "mcp__infinitary__" + toolName, arguments: JSON.stringify(toolArgs) }], source: { kind: "model" } },
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 1 },
    });
    event(sessionId, "tool/call", { turn: 1, step: 1, callId: "c1", name: "mcp__infinitary__" + toolName, arguments: JSON.stringify(toolArgs) });
    const called = await mcp(toolName, toolArgs);
    event(sessionId, "tool/result", {
      turn: 1,
      step: 1,
      message: { id: "t1", role: "tool", toolCallId: "c1", content: [{ type: "text", text: called.answered?.content?.[0]?.text ?? "" }], isError: called.answered?.isError === true, source: { kind: "tool", callId: "c1" } },
    });
    event(sessionId, "assistant/message", {
      turn: 1,
      step: 2,
      message: { id: "a2", role: "assistant", content: [{ type: "text", text: "Done: " + JSON.stringify(called.listed) }], source: { kind: "model" } },
      usage: { inputTokens: 20, outputTokens: 8 },
    });
    event(sessionId, "turn/end", { turn: 1, reason: { kind: "completed" } });
    while (followups.length > 0) {
      const next = followups.shift();
      event(sessionId, "turn/start", { turn: 2 });
      event(sessionId, "user/message", { id: "u2", role: "user", content: [{ type: "text", text: next }], source: { kind: "user" } });
      event(sessionId, "assistant/message", {
        turn: 2,
        step: 1,
        message: { id: "a3", role: "assistant", content: [{ type: "text", text: "Steered: " + next }], source: { kind: "model" } },
        usage: { inputTokens: 3, outputTokens: 2 },
      });
      event(sessionId, "turn/end", { turn: 2, reason: { kind: "completed" } });
    }
    busy = false;
    status(sessionId, "idle");
    return;
  }
  if (message.method === "shutdown") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    process.exit(0);
  }
});
`,
  );
  return script;
}

const noteTool: BoundTool = boundTool({
  name: "note_progress",
  label: "Note progress",
  description: "Put one line on the task's timeline.",
  parameters: Type.Object({ text: Type.String() }),
  run: ({ text }) => ({ text: `Noted: ${text}` }),
});

const open: ModelSession[] = [];
afterEach(async () => {
  for (const session of open.splice(0)) {
    session.dispose();
    await session.closed();
  }
});

function setUp(
  options: {
    tools?: BoundTool[];
    approval?: { mode: "full" | "auto" | "ask" };
    actionGate?: ActionGateAsk;
    builtins?: "coding" | "none";
    fenced?: true;
    cwd?: string;
    rejectEffort?: boolean;
  } = {},
) {
  const home = scratchDir("dsh-session-");
  const cwd = options.cwd ?? join(home, "project");
  const recordDir = join(home, "record");
  const logPath = join(home, "dsh-log.json");
  const script = fakeDshScript(logPath, options.rejectEffort ?? false);
  const events: SessionEvent[] = [];
  const launches: string[][] = [];
  const factory = createDshSessionFactory({
    launch: async () => {
      const args = [script];
      launches.push(args);
      return { command: process.execPath, args };
    },
    patchDir: join(home, "patches"),
    runBash: async (input) => ({
      kind: "done",
      exitCode: 0,
      output: `ran: ${input.command}`,
    }),
  });
  const base = codingSpec({
    binding: { backend: "dsh" },
    cwd,
    instructions: "You are a crewmate on the print shop project.",
    tools: options.tools ?? [noteTool],
    recordDir,
    model: { provider: "dsh", id: "trymorse/deepseek/deepseek-v4.1-flash" },
  });
  const spec: SessionSpec = {
    ...base,
    builtins: options.builtins ?? "coding",
    ...(options.fenced ? { fenced: true } : {}),
    ...(options.approval ? { approval: () => options.approval ?? { mode: "full" as const } } : {}),
    ...(options.actionGate ? { actionGate: options.actionGate } : {}),
  };
  const start = async (next: SessionSpec = spec) => {
    const session = await factory.open(next);
    open.push(session);
    session.subscribe((event) => events.push(event));
    return session;
  };
  const log = () => {
    const rows = readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    return {
      queries: rows
        .filter((row) => row.query)
        .map((row) => row.query as { sessionId: string; text: string }),
      inits: rows.filter((row) => row.init).map((row) => row.init as Record<string, unknown>),
      resumed: rows.filter((row) => row.resumed).map((row) => row.resumed as { sessionId: string }),
      patchPaths: rows.filter((row) => row.patchPath).map((row) => row.patchPath as string),
    };
  };
  return { start, events, log, spec, cwd, recordDir, factory, logPath, launches };
}

describe("the DeepSeek Harness session backend", () => {
  it("runs a prompt through a DSH runtime, bridging the app's tools", async () => {
    const { start, events, log, spec, recordDir } = setUp();
    const session = await start();
    expect(session.controlProfile).toBe(DSH_CONTROL_PROFILE);
    await session.prompt("Hello there");
    expect(log().queries).toEqual([{ sessionId: session.sessionId, text: "Hello there" }]);
    // The prompt is the role's own; the runtime is told the DSH route.
    expect(log().inits[0]).toMatchObject({
      cwd: spec.cwd,
      provider: "trymorse",
      model: "deepseek/deepseek-v4.1-flash",
      approvalRequests: true,
    });
    const types = events.map((event) => event.type);
    expect(types).toContain("request_started");
    expect(types).toContain("input_read");
    expect(types).toContain("assistant_delta");
    expect(types).toContain("tool_start");
    expect(types).toContain("tool_end");
    expect(types).toContain("turn_end");
    expect(types).toContain("turn_closed");
    const started = events.find((event) => event.type === "tool_start");
    expect(started).toMatchObject({ toolName: "note_progress", callId: "c1" });
    const deltas = events
      .filter(
        (event): event is Extract<SessionEvent, { type: "assistant_delta" }> =>
          event.type === "assistant_delta",
      )
      .map((event) => event.text);
    expect(deltas.join("")).toContain("Calling a tool.");
    expect(deltas.join("")).toContain('Done: ["note_progress"');
    const turnEnd = events.find((event) => event.type === "turn_end");
    expect(turnEnd).toMatchObject({ taskId: "task-1" });
    // The app's own record, in the Pi dialect, holds the turn.
    const read = readSession(session.recordPath() as string);
    expect(read.sessionId).toBe(session.sessionId);
    expect(session.resume()).toEqual({ backend: "dsh", sessionId: session.sessionId });
    expect(readFileSync(session.recordPath() as string, "utf8")).toContain("Calling a tool.");
    expect(recordDir).toBeTruthy();
  });

  it("gates a bridged coding call through the action gate", async () => {
    const asked: GateAction[] = [];
    const actionGate: ActionGateAsk = async (action): Promise<GateVerdict> => {
      asked.push(action);
      return action.tool === "bash" && action.key !== undefined
        ? { run: false, step: "ask", key: action.key, text: "The gate refused this command." }
        : { run: true, step: "pass", key: action.key ?? "k" };
    };
    const home = scratchDir("dsh-gate-");
    const cwd = join(home, "project");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, "note.txt"), "secret contents");
    const { start, events } = setUp({ actionGate, cwd, approval: { mode: "ask" } });
    const session = await start();
    await session.prompt("BASH it");
    // The coding bash call went through the gate; the refusal reached DSH as the tool's error.
    expect(asked.some((action) => action.tool === "bash")).toBe(true);
    const end = events.find((event) => event.type === "tool_end");
    expect(end).toMatchObject({ toolName: "bash", isError: true });
    const record = readFileSync(session.recordPath() as string, "utf8");
    expect(record).toContain("The gate refused this command.");
  });

  it("delivers a steer as a DSH follow-up and closes the turn once", async () => {
    const { start, events, log } = setUp();
    const session = await start();
    const prompt = session.prompt("First");
    // Wait until the fake is mid-turn (it emitted its first tool call).
    await new Promise<void>((done) => {
      const off = session.subscribe((event) => {
        if (event.type === "tool_start") {
          off();
          done();
        }
      });
    });
    await session.steer("Second", undefined, "ord-1");
    await prompt;
    expect(log().queries.map((query) => query.text)).toEqual(["First", "Second"]);
    const turnEnds = events.filter((event) => event.type === "turn_end");
    expect(turnEnds.length).toBe(1);
    expect(turnEnds[0]).toMatchObject({ usage: { input: 33, output: 15 } });
    const reads = events.filter((event) => event.type === "input_read");
    expect(reads.at(-1)).toMatchObject({ order: "ord-1" });
  });

  it("rejects a prompt while a turn runs", async () => {
    const { start } = setUp();
    const session = await start();
    const first = session.prompt("One");
    await expect(session.prompt("Two")).rejects.toThrow("still working");
    await first;
  });

  it("resumes a DSH session by its saved id", async () => {
    const { start, log } = setUp();
    const session = await start();
    const id = session.sessionId;
    await session.prompt("First");
    session.dispose();
    await session.closed();
    const resumed = await start({
      ...codingSpec({
        binding: { backend: "dsh" },
        cwd: join(scratchDir("dsh-session-resume-"), "project"),
        tools: [noteTool],
        model: { provider: "dsh", id: "trymorse/deepseek/deepseek-v4.1-flash" },
        resume: { backend: "dsh", sessionId: id },
      }),
      builtins: "coding",
    });
    expect(resumed.sessionId).toBe(id);
    expect(log().resumed.at(-1)).toEqual({ sessionId: id });
  });

  it("falls back to DSH's own effort when the model refuses the level", async () => {
    const { start, log } = setUp({ rejectEffort: true });
    const session = await start();
    await session.prompt("Hi");
    expect(log().inits.length).toBe(2);
    expect(log().inits[0]?.reasoningEffort).toBe("medium");
    expect(log().inits[1]?.reasoningEffort).toBeUndefined();
    expect(session.reasoning()).toEqual({ level: "default" });
  });

  it("reattaches a fresh runtime with the new prompt and resumes the same session", async () => {
    const { start, log, launches } = setUp();
    const session = await start();
    const id = session.sessionId;
    await session.prompt("First");
    expect(launches.length).toBe(1);
    session.serveInstructions({ text: "A new served rule.", sha: "sha-new" });
    await session.prompt("Second");
    expect(launches.length).toBe(2);
    expect(log().resumed.at(-1)).toEqual({ sessionId: id });
    expect(log().queries.map((query) => query.text)).toEqual(["First", "Second"]);
    // The second runtime's patch carries the new served text.
    const patch = readFileSync(log().patchPaths.at(-1) ?? "", "utf8");
    expect(patch).toContain("A new served rule.");
  });

  it("builds a patch whose prompt defuses DSH interpolation and turns its own tools off", () => {
    const text = dshPatchText({
      prompt: "Use {{model}} and {{name}}.",
      server: {
        name: "infinitary",
        url: "http://127.0.0.1:1234/mcp",
        headers: [{ name: "Authorization", value: "Bearer k" }],
      },
    });
    expect(text).toContain('personaPrefix: "Use { {model}} and { {name}}."');
    expect(text).toContain("includeHarnessIdentity: false");
    expect(text).toContain("includeRuntimeContext: false");
    expect(text).toContain("infinitary:");
    for (const row of DSH_DISABLED_ROWS) expect(text).toContain(`- id: ${row}\n  disabled: true`);
  });
});

// Silence an unused import warning when the readSession helper is only used in one test.
void DshSession;
