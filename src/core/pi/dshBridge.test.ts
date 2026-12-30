import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DshSdkConnection, dshRouteOf, dshSdkCommand, streamThroughDsh } from "./dshBridge";

/** A stand-in DSH SDK runtime: speaks the JSON-RPC protocol over stdio. */
function fakeDshScript(): string {
  const dir = scratchDir("dsh-fake-");
  const script = join(dir, "fake-dsh.mjs");
  writeFileSync(
    script,
    `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const event = (sessionId, type, data) => send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type, seq: 1, time: Date.now(), data } } });
rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { serverInfo: { name: "deepseek-harness-sdk-runtime", version: "0.0.1" } } });
  } else if (message.method === "session/query") {
    const sessionId = message.params.sessionId;
    send({ jsonrpc: "2.0", id: message.id, result: { kind: "prompt", messageId: "m1" } });
    send({ jsonrpc: "2.0", method: "session.status", params: { sessionId, status: "running" } });
    event(sessionId, "turn/start", { turn: 1 });
    event(sessionId, "assistant/message", {
      turn: 1,
      step: 1,
      message: { role: "assistant", content: [{ type: "text", text: "Hello from DSH" }] },
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
    event(sessionId, "turn/end", { turn: 1, reason: { kind: "completed" } });
    send({ jsonrpc: "2.0", method: "session.status", params: { sessionId, status: "idle" } });
  } else if (message.method === "shutdown") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    process.exit(0);
  }
});
`,
  );
  return script;
}

const model = {
  id: "fireworks/accounts/fireworks/models/deepseek-v4p1-flash",
  name: "DeepSeek V4.1 Flash",
  provider: "dsh",
  api: "openai-completions",
  baseUrl: "dsh://sdk",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 8192,
} as never;

it("maps DSH SDK events onto a Pi assistant message stream", async () => {
  const script = fakeDshScript();
  const stream = await streamThroughDsh(
    model,
    {
      systemPrompt: "You are a helper.",
      messages: [{ role: "user", content: "Hi", timestamp: 0 }],
    } as never,
    { command: process.execPath, args: [script] } as never,
  );
  const events: Array<{ type: string; delta?: string }> = [];
  for await (const event of stream) events.push(event as { type: string; delta?: string });
  const deltas = events.filter((event) => event.type === "text_delta").map((event) => event.delta);
  expect(deltas.join("")).toBe("Hello from DSH");
  const final = await stream.result();
  expect(final.content[0]).toMatchObject({ type: "text", text: "Hello from DSH" });
  expect(final.stopReason).toBe("stop");
  expect(final.usage).toMatchObject({ input: 10, output: 5, totalTokens: 15 });
});

it("reports a failed DSH turn as an error result", async () => {
  const dir = scratchDir("dsh-fake-fail-");
  const script = join(dir, "fake-dsh-fail.mjs");
  writeFileSync(
    script,
    `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { serverInfo: { name: "fake" } } });
  } else if (message.method === "session/query") {
    const sessionId = message.params.sessionId;
    send({ jsonrpc: "2.0", id: message.id, result: { kind: "prompt", messageId: "m1" } });
    send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type: "turn/end", seq: 1, time: 0, data: { turn: 1, reason: { kind: "error", error: { message: "provider refused" } } } } } });
  }
});
`,
  );
  const stream = await streamThroughDsh(
    model,
    { systemPrompt: "", messages: [{ role: "user", content: "Hi", timestamp: 0 }] } as never,
    { command: process.execPath, args: [script] } as never,
  );
  const final = await stream.result();
  expect(final.stopReason).toBe("error");
  expect(final.errorMessage).toContain("provider refused");
});

it("resolves the DSH command from DSH_BIN and the default profile", async () => {
  expect(await dshSdkCommand({ DSH_BIN: "/opt/dsh" } as never)).toEqual({
    command: "/opt/dsh",
    args: ["--profile", "sdk"],
  });
  expect(
    (await dshSdkCommand({ DSH_BIN: "/opt/dsh", DSH_SDK_PROFILE: "sdk-preset" } as never)).args,
  ).toEqual(["--profile", "sdk-preset"]);
  // The person's own DSH app profile (`web`) is not the SDK runtime's profile.
  expect((await dshSdkCommand({ DSH_BIN: "/opt/dsh", DSH_PROFILE: "web" } as never)).args).toEqual([
    "--profile",
    "sdk",
  ]);
  expect(
    (await dshSdkCommand({ DSH_BIN: "/opt/dsh", DSH_PATCH: "/tmp/patch.yml" } as never)).args,
  ).toEqual(["--profile", "sdk", "--patch", "/tmp/patch.yml"]);
});

it("splits a DSH model id into its DSH provider and model", () => {
  expect(dshRouteOf({ id: "fireworks/accounts/fireworks/models/x", provider: "dsh" })).toEqual({
    provider: "fireworks",
    id: "accounts/fireworks/models/x",
  });
  expect(dshRouteOf({ id: "x", provider: "dsh" })).toBeUndefined();
  expect(dshRouteOf({ id: "fireworks/x", provider: "openai" })).toBeUndefined();
});

it("speaks JSON-RPC over stdio with a DSH SDK connection", async () => {
  const script = fakeDshScript();
  const connection = new DshSdkConnection(process.execPath, [script], {});
  const result = await connection.request<{ serverInfo?: { name?: string } }>("initialize", {});
  expect(result.serverInfo?.name).toBe("deepseek-harness-sdk-runtime");
  connection.close();
});
