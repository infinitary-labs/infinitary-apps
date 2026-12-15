import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { type AcpToolCallSeen, AcpToolServer } from "../src/core/antigravity/acpToolServer";
import { claudeToolServer } from "../src/core/claude/claudeTaskTools";
import { DaybreakSession } from "../src/core/pi/daybreakSession";
import { piToolOf } from "../src/core/pi/toolSpec";
import { WEB_SEARCH_TOOL } from "../src/core/pi/webSearchTool";
import { webSearchToolAnswer } from "../src/core/search/webSearchService";
import { type BoundTool, bindTool } from "../src/core/session/tools";
import type { DaybreakRequestFailure } from "../src/shared/daybreak";
import { DaybreakBlocked } from "../src/shared/daybreakWords";

// The accepted failure rule requires partial findings to remain errors across every tool adapter.
// This credential-free failure was captured from the real Pi hosted-search development run.
const failure: DaybreakRequestFailure = {
  requestId: "7b67db20-c47b-48f1-b50e-3e895aec7ccf",
  accountId: "acct-codex",
  model: { provider: "openai-codex", id: "gpt-6.1-sol" },
  requested: true,
  sent: true,
  reported: "standard",
  phase: "unconfirmed",
  failure: "unconfirmed",
};
const text = "Daybreak Blue was not confirmed. Partial findings: BrowserWindow | Electron.";
const args = { query: "Electron BrowserWindow" };

function searchTool(failed: boolean): BoundTool {
  return bindTool(WEB_SEARCH_TOOL, {
    onWebSearch: async () =>
      webSearchToolAnswer({
        text,
        isError: failed,
        ...(failed ? { daybreakFailure: failure } : {}),
      }),
  });
}

type Result = {
  content: unknown;
  isError?: boolean;
  details?: unknown;
  observed?: AcpToolCallSeen[];
};

async function piResult(tool: BoundTool): Promise<Result> {
  return piToolOf(tool).execute("search-call", args, undefined, undefined, undefined as never);
}

const adapters: { name: string; run(tool: BoundTool): Promise<Result> }[] = [
  { name: "Pi", run: piResult },
  {
    name: "Claude MCP",
    run: async (tool) => {
      const server = claudeToolServer([tool]);
      const client = new Client({ name: "daybreak-tool-protocol", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        return CallToolResultSchema.parse(
          await client.callTool({ name: "web_search", arguments: args }),
        );
      } finally {
        await client.close();
        await server.instance.close();
      }
    },
  },
  {
    name: "Antigravity MCP",
    run: async (tool) => {
      const observed: AcpToolCallSeen[] = [];
      const server = new AcpToolServer([tool], (call) => observed.push(call));
      return { ...(await server.call("web_search", args)), observed };
    },
  },
];

describe.each(adapters)("Daybreak tool results on $name", ({ run }) => {
  it.each([true, false])(
    "preserves explicit failure=%s without classifying prose",
    async (failed) => {
      const result = await run(searchTool(failed));
      expect(result.content).toEqual([{ type: "text", text }]);
      expect(result.isError === true).toBe(failed);
      if (result.observed)
        expect(result.observed).toEqual([{ name: "web_search", isError: failed }]);
    },
  );
});

it("keeps the routed request identity in Pi's result and stops its owning operation", async () => {
  const result = await piResult(searchTool(true));
  const operation = new DaybreakSession();
  operation.toolResult(JSON.parse(JSON.stringify(result)));
  expect(operation.failure).toEqual(failure);
  expect(() => operation.assertOpen()).toThrow(DaybreakBlocked);
  expect(() => new DaybreakSession().assertOpen()).not.toThrow();
});

it("ignores failure prose and malformed diagnostics when admitting a later tool", async () => {
  const operation = new DaybreakSession();
  operation.toolResult(await piResult(searchTool(false)));
  operation.toolResult({ details: { daybreakFailure: { failure: "unconfirmed" } } });
  expect(operation.failure).toBeUndefined();
  expect(() => operation.assertOpen()).not.toThrow();
});
