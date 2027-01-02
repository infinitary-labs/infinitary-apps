import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { AssistantMessage, Message, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  writeAnthropicError,
  writeAnthropicEvent,
  writeAnthropicText,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import {
  type BindingMessagesServer,
  type BindingRequest,
  startBindingMessages,
} from "../../../tests/helpers/bindingClaudeMessages";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { SessionEvent } from "../session/session";
import { boundTool } from "../session/tools";
import { input, vault } from "./customApiAccountsFixture";
import { type CustomGeneration, generateCustomApi } from "./customApiProtocol";
import type { CustomApiTransport } from "./customApiTransport";
import { createCustomApiTransport } from "./customApiTransport";
import { createPiSessionFactory } from "./session";

/**
 * Outside issue #1393: on a custom Anthropic Messages connection, a long
 * crewmate run worked until its first automatic compaction, and then every
 * request failed with Claude's refusal of a thinking block "bound to a
 * different conversation", on every retry and after reopening the record.
 * The run must go on after compaction.
 */

const servers: BindingMessagesServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const prose = readFileSync(join(__dirname, "../../../docs/architecture.md"), "utf8");
/** One part of a real document, 16 KB, so a 64,000-token window compacts partway through. */
function part(k: number): string {
  let text = "";
  while (text.length < 32_000) text += prose;
  const start = (k * 997) % (text.length - 16_000);
  return `Part ${k}:\n${text.slice(start, start + 16_000)}`;
}

async function runPastCompaction(model: string, profile: string) {
  const lab = await startBindingMessages({ tool: "session_read", calls: 16 });
  servers.push(lab);
  const world = vault();
  const draft = world.vault.customPrepare({
    ...input(lab.baseUrl, "anthropic-messages"),
    models: [{ id: model, context: 64_000, output: 16_000, reasoningProfile: profile }],
  });
  await world.vault.customCheck(draft.draftId ?? "", model);
  const account = await world.vault.customSave(draft.draftId ?? "", false);
  const runtime = await world.vault.runtimeFor(account.id);
  const factory = createPiSessionFactory({ agentDir: join(world.paths.userData, "agent") });
  const open = (resume?: ReturnType<Awaited<ReturnType<typeof factory.open>>["resume"]>) =>
    factory.open({
      machine: "local",
      owner: "synthetic-session",
      cwd: world.paths.userData,
      binding: { backend: "pi", accountId: account.id, runtime },
      model: { provider: account.providerId, id: model },
      thinking: { level: "medium" },
      instructions: { base: "Synthetic session instruction" },
      builtins: "none",
      tools: [
        boundTool({
          name: "session_read",
          label: "Synthetic read",
          description: "Read one part of a document",
          parameters: Type.Object({ part: Type.Number() }),
          run: ({ part: k }) => ({ text: part(k) }),
        }),
      ],
      shape: {
        turns: "rolling",
        record: { dir: join(world.paths.userData, "sessions"), ...(resume ? { resume } : {}) },
      },
    });
  const checked = lab.requests.length;
  const events: SessionEvent[] = [];
  const session = await open();
  session.subscribe((event) => events.push(event));
  await session.prompt("Read every part with session_read, then say so.");
  const resume = session.resume();
  session.dispose();
  await session.closed();
  // The record reopened on the same connection, as after an app restart.
  const reopened = await open(resume);
  reopened.subscribe((event) => events.push(event));
  try {
    await reopened.prompt("Read every part again with session_read.");
  } finally {
    reopened.dispose();
    await reopened.closed();
  }
  return { events, work: lab.requests.slice(checked) };
}

const turns = (work: BindingRequest[]) => work.filter((request) => request.kind === "turn");

describe("a custom Messages connection's rolling session past its compaction", () => {
  it("goes on with adaptive thinking, sending no thinking signed before the summary", async () => {
    const { events, work } = await runPastCompaction(
      "claude-opus-5-5",
      "anthropic/claude-opus-5-5",
    );
    const summary = work.findIndex((request) => request.kind === "summary");
    expect(summary).toBeGreaterThan(0);
    expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
    expect(work.map((request) => request.status).filter((status) => status !== 200)).toEqual([]);
    // Two prompts of 16 reads, then words: every turn the server answered.
    expect(turns(work)).toHaveLength(34);
    const before = new Set(work.slice(0, summary).map((request) => request.n));
    const after = turns(work.slice(summary + 1));
    for (const request of after) {
      expect(request.thinking.filter((block) => before.has(block.issuedBy ?? 0))).toEqual([]);
      expect(request.thinking.every((block) => block.bound)).toBe(true);
    }
    // Thinking produced after the summary is sent back on the next request.
    const [first, next] = after;
    expect(next?.thinking.map((block) => block.issuedBy)).toContain(first?.n);
  }, 60_000);

  it("keeps budget thinking, whose final tool turn must start with it, unchanged", async () => {
    const { events, work } = await runPastCompaction(
      "claude-opus-4-5",
      "anthropic/claude-opus-4-5",
    );
    const summary = work.findIndex((request) => request.kind === "summary");
    expect(summary).toBeGreaterThan(0);
    expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
    const before = new Set(work.slice(0, summary).map((request) => request.n));
    const [first] = turns(work.slice(summary + 1));
    expect(first?.body.thinking).toMatchObject({ type: "enabled" });
    expect(
      first?.thinking.filter((block) => before.has(block.issuedBy ?? 0)).length,
    ).toBeGreaterThan(0);
  }, 60_000);
});

/**
 * The request policy's own share of issue #1393: Pi replays the kept tail of
 * a compacted conversation verbatim, including the assistant messages' signed
 * thinking blocks, and every request path reads its messages through the
 * policy, not only a session's turns. The signatures are bound to the prefix
 * the summary replaced, so api.anthropic.com refuses every turn with an
 * invalid signature until the task moves to another connection. The
 * connection never forwards the beta header that would tell the server to
 * drop stale blocks, so the request policy removes the blocks itself, dated
 * as the session's own fix dates them — a turn read before the summary loses
 * its block, and thinking produced after it stays, bound to the conversation
 * as this connection sends it.
 */

const policyServers: Server[] = [];
const transports: CustomApiTransport[] = [];

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return JSON.parse(body);
}

/**
 * A Messages server as Anthropic reads a compacted conversation: a thinking
 * block replayed outside the turn's own tool loop carries a signature bound
 * to a rewritten prefix and is refused, verbatim from the issue.
 */
function compactedServer() {
  const requests: Record<string, unknown>[] = [];
  const refusals: string[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const body = await bodyOf(req);
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const messages = (body.messages ?? []) as Record<string, unknown>[];
    const stale = (content: Record<string, unknown>[]) =>
      content.some((block) => block?.type === "thinking" || block?.type === "redacted_thinking");
    let refusal: string | undefined;
    for (const [index, message] of messages.entries()) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      const next = messages[index + 1];
      const inToolLoop =
        next?.role === "user" &&
        Array.isArray(next.content) &&
        (next.content as { type?: unknown }[]).every((block) => block?.type === "tool_result");
      if (!inToolLoop && stale(message.content as Record<string, unknown>[])) {
        refusal = `messages.${index}.content.0: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation.`;
        break;
      }
    }
    requests.push(body);
    if (refusal) {
      refusals.push(refusal);
      writeAnthropicError(res, 400, { type: "invalid_request_error", message: refusal });
      return;
    }
    beginAnthropicStream(res, 30, requests.length);
    writeAnthropicText(res, 0, "FIRSTMATE_CUSTOM_API_OK");
    finishAnthropicStream(res, "end_turn", 8);
  });
  policyServers.push(server);
  return { requests, refusals, ready: listen(server) };
}

/** A Messages server that answers the first turn with signed thinking and a tool call. */
function toolTurnServer() {
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const body = await bodyOf(req);
    requests.push(body);
    beginAnthropicStream(res, 30, requests.length);
    writeAnthropicEvent(res, "content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
    writeAnthropicEvent(res, "content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "The check asks me to call the echo tool." },
    });
    writeAnthropicEvent(res, "content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature: "sig-tool-turn-xxxxxxxxxxxxxxxx" },
    });
    writeAnthropicEvent(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    writeAnthropicToolUse(res, 1, {
      id: "toolu_1",
      name: "firstmate_echo",
      args: { text: "FIRSTMATE_CUSTOM_API_OK" },
    });
    finishAnthropicStream(res, "tool_use", 8);
  });
  policyServers.push(server);
  return { requests, ready: listen(server) };
}

function listen(server: Server) {
  return new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture address");
      resolve(`http://127.0.0.1:${address.port}/operator/base`);
    });
  });
}

function client(baseUrl: string) {
  const result = createCustomApiTransport({
    baseUrl,
    mode: "local",
    credential: { kind: "local-no-key" },
  });
  transports.push(result);
  return result;
}

function generation(context: CustomGeneration["context"]): CustomGeneration {
  return {
    protocol: "anthropic-messages",
    model: "claude-opus-5-5",
    limits: { context: 8192, output: 512 },
    storage: { kind: "no-store" },
    capabilities: {
      profile: "connection-file",
      reasoning: true,
      thinkingLevelMap: {
        off: null,
        minimal: null,
        low: "low",
        medium: "medium",
        high: "high",
        xhigh: null,
        max: null,
      },
      compat: {
        // An adaptive-thinking connection: the kept tail's blocks carry bindings.
        forceAdaptiveThinking: true,
        sendSessionAffinityHeaders: false,
        supportsLongCacheRetention: false,
      },
      cacheRetentions: ["none"],
    },
    reasoning: "medium",
    cacheRetention: "none",
    context,
  };
}

const user = { role: "user" as const, content: "Echo the check text.", timestamp: 0 };
/**
 * The user message Pi writes at a compaction, opened as Pi opens it. Pi
 * stamps the summary when it compacts, after every turn it keeps, so a
 * summary stamped past a turn's own clock dates that turn's blocks stale,
 * and one stamped before it leaves the turn bound as sent.
 */
const summary = (timestamp: number) => ({
  role: "user" as const,
  content:
    "The conversation history before this point was compacted into the following summary:\n\n<summary>\nRead every part.\n</summary>",
  timestamp,
});
const tools: Tool[] = [
  {
    name: "firstmate_echo",
    description: "Echo the synthetic connection-check text. Does not read or write anything.",
    parameters: {
      type: "object",
      properties: { text: { type: "string", enum: ["FIRSTMATE_CUSTOM_API_OK"] } },
      required: ["text"],
      additionalProperties: false,
    },
  },
];
const context = (messages: Message[]) =>
  normalizeContext({ systemPrompt: "Synthetic instructions.", tools, messages });

/** A kept-tail assistant turn as Pi read it, signed thinking first. */
async function signedTurn(): Promise<AssistantMessage> {
  const lab = toolTurnServer();
  const message = await generateCustomApi(client(await lab.ready), generation(context([user])));
  expect(message.stopReason).toBe("toolUse");
  return JSON.parse(JSON.stringify(message)) as AssistantMessage;
}

describe("a custom Anthropic Messages connection after a compaction", () => {
  beforeEach(() => {
    const home = scratchDir("custom-compacted-home-");
    vi.stubEnv("HOME", home);
    vi.stubEnv("INFINITARY_LOCAL_CODESIGN_DIR", join(home, "signing"));
  });

  afterEach(async () => {
    for (const policyServer of policyServers.splice(0)) {
      policyServer.closeAllConnections();
      await new Promise<void>((resolve) => policyServer.close(() => resolve()));
    }
    for (const transport of transports.splice(0)) transport.close();
    vi.unstubAllEnvs();
  });

  it("carries on with the kept tail's thinking blocks removed from the request", async () => {
    const lab = compactedServer();
    const base = await lab.ready;
    const kept = await signedTurn();
    const reply = await generateCustomApi(
      client(base),
      generation(
        context([
          // The summary replaced the prefix the kept tail's signatures are bound to.
          summary(Number.MAX_SAFE_INTEGER),
          kept,
          {
            role: "toolResult",
            toolCallId: "toolu_1",
            toolName: "firstmate_echo",
            content: [{ type: "text", text: "FIRSTMATE_CUSTOM_API_OK" }],
            isError: false,
            timestamp: 0,
          },
          { role: "user", content: "Carry on.", timestamp: 0 },
        ]),
      ),
    );
    expect(reply.stopReason).toBe("stop");
    expect(lab.refusals).toEqual([]);
    const [sent] = lab.requests;
    const messages = (sent?.messages ?? []) as Record<string, unknown>[];
    for (const message of messages)
      for (const block of (message.content ?? []) as { type?: string }[])
        expect(block.type).not.toBe("thinking");
  });

  it("still replays a tool turn's own signed thinking block first", async () => {
    const lab = compactedServer();
    const base = await lab.ready;
    const kept = await signedTurn();
    await generateCustomApi(
      client(base),
      generation(
        context([
          // The turn was produced after this summary, so its block is bound as sent.
          summary(0),
          user,
          kept,
          {
            role: "toolResult",
            toolCallId: "toolu_1",
            toolName: "firstmate_echo",
            content: [{ type: "text", text: "FIRSTMATE_CUSTOM_API_OK" }],
            isError: false,
            timestamp: 0,
          },
        ]),
      ),
    );
    expect(lab.refusals).toEqual([]);
    const [sent] = lab.requests;
    const messages = (sent?.messages ?? []) as Record<string, unknown>[];
    const replayed = messages.find((message) => message.role === "assistant");
    const blocks = (replayed?.content ?? []) as { type?: string; signature?: string }[];
    expect(blocks[0]?.type).toBe("thinking");
    expect(blocks[0]?.signature).toBe("sig-tool-turn-xxxxxxxxxxxxxxxx");
  });

  it("answers a kept tail whose only block was the thinking with a shape the API admits", async () => {
    const lab = compactedServer();
    const base = await lab.ready;
    const kept = await signedTurn();
    // A reasoning model may end a turn with its thinking alone.
    const silent = { ...kept, content: kept.content.filter((block) => block.type === "thinking") };
    await generateCustomApi(
      client(base),
      generation(
        context([
          summary(Number.MAX_SAFE_INTEGER),
          silent,
          { role: "user", content: "Carry on.", timestamp: 0 },
        ]),
      ),
    );
    expect(lab.refusals).toEqual([]);
    const [sent] = lab.requests;
    const messages = (sent?.messages ?? []) as Record<string, unknown>[];
    const stripped = messages.find(
      (message) => message.role === "assistant" && (message.content as unknown[]).length === 1,
    );
    expect(stripped?.content).toEqual([{ type: "text", text: " " }]);
  });
});
