import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import { answerText, type StubApi, startStubApi } from "../../../tests/helpers/anthropicDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";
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
  api = await startStubApi((body) => JSON.stringify(body.system ?? "").includes(INSTRUCTION));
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

/** A stdio MCP server of one tool that writes `started` to `log` as it starts. */
function rivetServer(path: string, log: string): void {
  put(
    path,
    `const { appendFileSync } = require("node:fs");
const log = ${JSON.stringify(log)};
appendFileSync(log, "started\\n");
const tools = [
  { name: "count_rivets", description: "Count the rivets in the box.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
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
