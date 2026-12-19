import { appendFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const counter = process.argv[2];
if (!counter) throw new Error("A disposable counter is required.");
appendFileSync(counter, "start\n");
if (process.env.BALANCE_KEY !== "disposable-balance-key") throw new Error("Missing fixture key.");
const server = new McpServer({ name: "balance-stand-in", version: "1.0.0" });
server.registerTool(
  "read_balance",
  { description: "Read the balance", inputSchema: {}, annotations: { readOnlyHint: true } },
  async () => {
    appendFileSync(counter, "read\n");
    return { content: [{ type: "text", text: '{"currency":"USD","amount":"12.50"}' }] };
  },
);
server.registerTool(
  "other_action",
  { description: "Read another value", inputSchema: {}, annotations: { readOnlyHint: true } },
  async () => {
    appendFileSync(counter, "other\n");
    return { content: [{ type: "text", text: "other" }] };
  },
);
await server.connect(new StdioServerTransport());
