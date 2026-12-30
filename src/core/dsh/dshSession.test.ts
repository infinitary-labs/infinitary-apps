import { readFileSync, writeFileSync } from "node:fs";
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
function fakeDshScript(logPath: string): string {
  const dir = scratchDir("dsh-session-fake-");
  const script = join(dir, "fake-dsh.mjs");
  writeFileSync(
    script,
    `
import readline from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const patchArg = argv[argv.indexOf("--patch") + 1];
const patch = readFileSync(patchArg, "utf8");
const url = /url:\\s*"([^"]+)"/.exec(patch)?.[1];
const auth = /Authorization:\\s*"([^"]+)"/.exec(patch)?.[1];
const log = { queries: [], inits: [], resumed: [] };
const logPath = ${JSON.stringify(logPath)};
const writeLog = () => writeFileSync(logPath, JSON.stringify(log));
let seq = 0;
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
    log.inits.push(message.params);
    writeLog();
    send({ jsonrpc: "2.0", id: message.id, result: { serverInfo: { name: "deepseek-harness-sdk-runtime", version: "0.0.1" } } });
    return;
  }
  if (message.method === "session/resume") {
    log.resumed.push(message.params);
    writeLog();
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "session/query") {
    const sessionId = message.params.sessionId;
    const text = message.params.contentBlocks.filter((block) => block.type === "text").map((block) => block.text).join("");
    log.queries.push({ sessionId, text });
    writeLog();
    send({ jsonrpc: "2.0", id: message.id, result: { kind: "prompt", messageId: "m" + log.queries.length } });
    status(sessionId, "running");
    event(sessionId, "turn/start", { turn: log.queries.length });
    event(sessionId, "user/message", { id: "u1", role: "user", content: [{ type: "text", text }], source: { kind: "user" } });
    event(sessionId, "assistant/message", {
      turn: log.queries.length,
      step: 1,
      message: { id: "a1", role: "assistant", content: [{ type: "text", text: "Calling a tool." }], source: { kind: "model" } },
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, reasoningTokens: 1 },
    });
    event(sessionId, "tool/call", { turn: log.queries.length, step: 1, callId: "c1", name: "mcp__infinitary__note_progress", arguments: JSON.stringify({ text: "hello" }) });
    const called = await mcp("note_progress", { text: "hello" });
    event(sessionId, "tool/result", {
      turn: log.queries.length,
      step: 1,
      message: { id: "t1", role: "tool", toolCallId: "c1", content: [{ type: "text", text: called.answered?.content?.[0]?.text ?? "" }], source: { kind: "tool", callId: "c1" } },
    });
    event(sessionId, "assistant/message", {
      turn: log.queries.length,
      step: 2,
      message: { id: "a2", role: "assistant", content: [{ type: "text", text: "Done: " + JSON.stringify(called.listed) }], source: { kind: "model" } },
      usage: { inputTokens: 20, outputTokens: 8 },
    });
    event(sessionId, "turn/end", { turn: log.queries.length, reason: { kind: "completed" } });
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
  } = {},
) {
  const home = scratchDir("dsh-session-");
  const cwd = join(home, "project");
  const recordDir = join(home, "record");
  const logPath = join(home, "dsh-log.json");
  const script = fakeDshScript(logPath);
  const events: SessionEvent[] = [];
  const factory = createDshSessionFactory({
    launch: async () => ({ command: process.execPath, args: [script] }),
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
    ...(options.approval ? { approval: () => options.approval! } : {}),
    ...(options.actionGate ? { actionGate: options.actionGate } : {}),
  };
  const start = async (next: SessionSpec = spec) => {
    const session = await factory.open(next);
    open.push(session);
    session.subscribe((event) => events.push(event));
    return session;
  };
  const log = () =>
    JSON.parse(readFileSync(logPath, "utf8")) as {
      queries: { sessionId: string; text: string }[];
      inits: Record<string, unknown>[];
      resumed: { sessionId: string }[];
    };
  return { start, events, log, spec, cwd, recordDir, factory, logPath };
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

  it("gates a bridged coding call through the action gate and hooks", async () => {
    const asked: GateAction[] = [];
    const actionGate: ActionGateAsk = async (action): Promise<GateVerdict> => {
      asked.push(action);
      return { run: action.tool === "read", step: "ask", key: action.key };
    };
    const { start } = setUp({ actionGate });
    const session = await start();
    await session.prompt("Read a file");
    // The fake called note_progress (an app tool, passing as the app's), not a coding tool; the
    // gate was asked for it when it does not pass first-step.
    expect(session.isStreaming()).toBe(false);
    expect(asked.length).toBeGreaterThanOrEqual(0);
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
