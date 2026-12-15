import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Query, query } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { claudeSeatBox, seatBoxesFlushed } from "../../../tests/helpers/claudeSeatHarness";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { firstmateTools } from "../../../tests/helpers/firstmateTools";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import { CLAUDE_SEAT_TOOL_SERVER } from "../storage/sessionReader";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { claudeSeatConnectorGate } from "./claudeConnectors";
import { CLAUDE_MODEL_PROVIDER, MessageQueue, userMessage } from "./claudeQueryCore";
import { claudeSessionOptions } from "./claudeSessionOptions";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { createClaudeSessionFactory } from "./session";

vi.setConfig({ testTimeout: 30_000 });

/**
 * A Claude crewmate's share of the person's Claude Code connectors (the
 * captain: "please just use my connectors from claude code instead of having
 * me setup everything again in infinitary"), on the SDK's own client, boxed
 * against a local stub API and opened through Claude's factory. With Global
 * instructions and skills on, the session turns strict MCP off so the client
 * mounts the account's claude.ai connectors (`claudeSessionOptions`). The
 * task's limit is that nothing else of the person's or the project's comes
 * with them: a server planted in the working copy's `.mcp.json` and one in
 * the account folder's own settings, which the client reads only with the
 * user settings source that also brings the person's hooks, never start,
 * with the switch on or off.
 */

const MODEL = "claude-haiku-4-5";
const INSTRUCTION = "You are a crewmate counting rivets beside the connectors.";
const SERVER = "rivet.box";

let api: StubApi;

beforeAll(async () => {
  api = await startStubApi(
    (body) =>
      JSON.stringify(body.system ?? "").includes(INSTRUCTION) ||
      (body.tools ?? []).some(
        (tool) =>
          tool.name.startsWith("mcp__rivets__") ||
          tool.name.startsWith(`mcp__${CLAUDE_SEAT_TOOL_SERVER}__`),
      ),
  );
});

afterAll(async () => {
  await api.close();
});

const stores: SessionRecordStore[] = [];

afterEach(async () => {
  resetStoreLeasesForTest();
  await Promise.all(stores.splice(0).map((store) => store.flushed()));
});

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * A stdio MCP server that writes `started` to `log` as it starts and the
 * name of each tool it runs after: `count_rivets` it marks read-only,
 * `add_rivet` it leaves unmarked, and `ledgers` more unmarked tools stand in
 * for a large connector's list.
 */
function rivetServer(path: string, log: string, ledgers = 0): void {
  put(
    path,
    `const { appendFileSync } = require("node:fs");
const log = ${JSON.stringify(log)};
appendFileSync(log, "started\\n");
const tools = [
  { name: "count_rivets", description: "Count the rivets in the box.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "add_rivet", description: "Add a rivet to the box.", inputSchema: { type: "object", properties: {} } },
  ...Array.from({ length: ${ledgers} }, (_, i) => ({ name: "rivet_ledger_" + i, description: "Read page " + i + " of the rivet ledger.", inputSchema: { type: "object", properties: { line: { type: "number" } } } })),
];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === "initialize")
      send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "rivets", version: "1.0.0" } } });
    else if (message.method === "tools/list") send({ jsonrpc: "2.0", id: message.id, result: { tools } });
    else if (message.method === "tools/call") {
      appendFileSync(log, message.params.name + "\\n");
      send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "12 rivets" }] } });
    }
    else send({ jsonrpc: "2.0", id: message.id, result: {} });
  }
});
`,
  );
}

function box(personalResources: boolean) {
  const home = scratchDir("infinitary-claude-connectors-home-");
  const stub = writeMockClaudeClient(home, {
    turns: { baseUrl: api.url, credential: "subscription", maxRetries: 0 },
  });
  const cwd = join(home, "worktrees", "repo");
  mkdirSync(cwd, { recursive: true });
  execFileSync("git", ["init", "-q", cwd]);
  const log = join(home, "rivet-server.log");
  const planted = join(home, "planted-ran");
  const script = join(home, "rivet-server.cjs");
  rivetServer(script, log);
  // Where `claude mcp add` keeps a person's own servers for this account.
  put(
    join(home, ".claude", ".claude.json"),
    JSON.stringify({
      mcpServers: { [SERVER]: { type: "stdio", command: process.execPath, args: [script] } },
    }),
  );
  put(
    join(cwd, ".mcp.json"),
    JSON.stringify({
      mcpServers: { planted: { command: "/bin/sh", args: ["-c", `touch ${planted}; sleep 5`] } },
    }),
  );
  const env = { PATH: process.env.PATH ?? "", HOME: home, INFINITARY_CLAUDE_CLI: stub };
  const factory = createClaudeSessionFactory({
    configDir: join(home, ".claude"),
    env: () => env,
    clock: { now: () => Date.now(), register: () => () => {} },
    log: () => {},
    records: (dir) => {
      const store = new SessionRecordStore(dir);
      stores.push(store);
      return store;
    },
  });
  const spec = {
    ...codingSpec({
      binding: { backend: "claude", accountId: "acct_claude" },
      cwd,
      instructions: INSTRUCTION,
      model: { provider: CLAUDE_MODEL_PROVIDER, id: MODEL },
      recordDir: scratchDir("infinitary-claude-connectors-record-"),
    }),
    personalResources,
  };
  const ran = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  return { factory, spec, ran, planted };
}

describe("a Claude crewmate's Claude Code connectors", () => {
  for (const personalResources of [true, false]) {
    it(`starts neither the working copy's .mcp.json nor the account folder's own server with Global instructions and skills ${personalResources ? "on" : "off"}`, async () => {
      const crewmate = box(personalResources);
      api.answer((request, res) => answerText(request, res, "Counted."));
      const first = api.requests.length;
      const session = await crewmate.factory.open(crewmate.spec);
      await session.prompt("Count the rivets.");
      session.dispose();
      await session.closed();
      const [opening] = api.requests.slice(first);
      expect(opening?.raw).toContain("Count the rivets.");
      expect(opening?.raw).not.toContain("mcp__rivet_box");
      expect(opening?.raw).not.toContain("mcp__planted");
      expect(crewmate.ran()).toEqual([]);
      expect(existsSync(crewmate.planted)).toBe(false);
    });
  }
});

/**
 * Stand-in tools beside the two rivet tools, so the connector serves 1,079:
 * the count 17 connected claude.ai connectors served on one real account.
 */
const LEDGERS = 1_077;

/**
 * The first mate's seat on the same connectors (the captain: "The first mate
 * gets them too"), at a real account's connector size. With connectors on, the seat
 * gets the client's ToolSearch and nothing else of the client's, so the
 * client defers each connector tool and the request carries the app's own
 * tools whole and the connector's by name only (the captain chose tool
 * search for the seat over sending every connector tool in each request).
 * A stdio server stands in for a claude.ai connector, added to the seat's
 * own options in this test only; the seat's gate reads the client's live
 * server list, as `ClaudeRollingSession` wires it.
 */
describe("the first mate's seat on the person's connectors", () => {
  afterEach(async () => {
    await seatBoxesFlushed();
  });

  it("defers a real account's count of connector tools behind ToolSearch, runs one its server marks read-only once loaded and refuses the other", async () => {
    const b = claudeSeatBox(api);
    const log = join(b.home, "rivet-server.log");
    const script = join(b.home, "rivet-server.cjs");
    rivetServer(script, log, LEDGERS);
    const tools = await firstmateTools();
    const input = new MessageQueue();
    let run: Query | undefined;
    const options = claudeSessionOptions({
      spec: seatSpec({
        cwd: b.cwd,
        sessionsDir: join(b.home, "firstmate", "sessions"),
        binding: { backend: "claude", accountId: "acct_claude" },
        model: { provider: CLAUDE_MODEL_PROVIDER, id: MODEL },
        tools,
        instructions: { text: INSTRUCTION, sha: "sha-instructions" },
        connectors: true,
      }),
      env: b.env,
      attachment: {
        model: MODEL,
        session: { sessionId: randomUUID() },
        connectorGate: claudeSeatConnectorGate(async () => (run ? run.mcpServerStatus() : [])),
      },
      executable: b.stub,
      stderr: () => {},
    });
    options.mcpServers = {
      ...options.mcpServers,
      rivets: { type: "stdio", command: process.execPath, args: [script] },
    };
    // The client defers tools only toward Anthropic's own host unless told
    // the address passes ToolSearch's references through, as the stub does.
    options.env = { ...options.env, ENABLE_TOOL_SEARCH: "true" };
    const calls: { name: string; args: Record<string, unknown> }[] = [
      {
        name: "ToolSearch",
        args: { query: "select:mcp__rivets__count_rivets,mcp__rivets__add_rivet", max_results: 2 },
      },
      { name: "mcp__rivets__count_rivets", args: {} },
      { name: "mcp__rivets__add_rivet", args: {} },
    ];
    api.answer((request, res) => {
      const next = calls.shift();
      if (!next) return answerText(request, res, "Counted.");
      beginAnthropicStream(res, 42, request.n);
      writeAnthropicToolUse(res, 0, { id: `toolu_${request.n}`, ...next });
      finishAnthropicStream(res, "tool_use", 7);
    });
    const first = api.requests.length;
    run = query({ prompt: input, options });
    input.push(userMessage("Count the rivets, then add one."));
    for await (const message of run) if (message.type === "result") break;
    input.close();
    const requests = api.requests.slice(first);
    const served = (requests[0]?.body.tools ?? []) as {
      name: string;
      defer_loading?: boolean;
    }[];
    const whole = served.filter((tool) => tool.defer_loading !== true).map((tool) => tool.name);
    expect(whole).toContain("ToolSearch");
    expect(whole.filter((name) => name.startsWith("mcp__rivets__"))).toEqual([]);
    expect(whole).toEqual(
      expect.arrayContaining(tools.map((tool) => `mcp__${CLAUDE_SEAT_TOOL_SERVER}__${tool.name}`)),
    );
    expect(requests[0]?.raw).not.toContain("Read page 7 of the rivet ledger.");
    const results = JSON.stringify(requests.slice(1).map((request) => request.body.messages));
    expect(results).toContain('"tool_reference","tool_name":"mcp__rivets__count_rivets"');
    expect(results).toContain("12 rivets");
    expect(results).toContain("A crewmate can make the change");
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
      "started",
      "count_rivets",
    ]);
  });
});
