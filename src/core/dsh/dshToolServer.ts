import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { validateToolArgs } from "../session/toolArgs";
import { type BoundTool, toolContent } from "../session/tools";

/**
 * The app's tools for one DeepSeek Harness session, served to the DSH
 * runtime over this computer's loopback as an MCP server (the protocol's
 * HTTP transport): the same bound tools Pi, Claude and Antigravity serve, by
 * the same names, descriptions and whole JSON schemas, each call checked
 * against its schema before it runs. DSH's MCP client names them
 * `mcp__infinitary__<tool>`.
 *
 * Anything on this computer can reach a loopback port, a web page among
 * them, so each session's server has its own 256-bit key, handed to DSH only
 * inside its generated profile patch (never on a command line), and a
 * request without it, one that names another host or one that carries an
 * origin is refused before it is read - the task channel's rules
 * (docs/axi-commands.md, "The channel").
 */

/** The MCP server name DSH sees the app's tools under (`mcp__infinitary__<name>`). */
export const DSH_TOOL_SERVER = "infinitary";

/** What DSH is told to reach: the address and the one header that carries the key. */
export type DshToolServerAddress = {
  name: string;
  url: string;
  headers: { name: string; value: string }[];
};

/** A call that ran, as the server saw it: which tool, and whether it answered an error. */
export type DshToolCallSeen = { name: string; isError: boolean };

export class DshToolServer {
  private readonly key = randomBytes(32).toString("hex");
  private server: Server | undefined;
  private port = 0;
  private readonly byName: Map<string, BoundTool>;
  private listed = false;

  constructor(
    tools: readonly BoundTool[],
    private readonly onCall?: (call: DshToolCallSeen) => void,
  ) {
    this.byName = new Map(tools.map((tool) => [tool.name, tool]));
  }

  /** Starts listening on a free loopback port; idempotent. */
  async start(): Promise<DshToolServerAddress> {
    if (!this.server) {
      const server = createServer((request, response) => {
        void this.handle(request, response);
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      this.port = (server.address() as AddressInfo).port;
      this.server = server;
    }
    return {
      name: DSH_TOOL_SERVER,
      url: `http://127.0.0.1:${this.port}/mcp`,
      // i18n-exempt: an HTTP header, never shown
      headers: [{ name: "Authorization", value: `Bearer ${this.key}` }],
    };
  }

  /** Whether DSH asked for the tools since the last read. */
  takeListed(): boolean {
    const listed = this.listed;
    this.listed = false;
    return listed;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private allowed(request: IncomingMessage): boolean {
    if (request.headers.origin !== undefined) return false;
    if (request.headers.host !== `127.0.0.1:${this.port}`) return false;
    const header = request.headers.authorization ?? "";
    // i18n-exempt: an HTTP header, never shown
    const expected = Buffer.from(`Bearer ${this.key}`);
    const given = Buffer.from(header);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? "").split("?")[0];
    if (!this.allowed(request)) {
      response.writeHead(403).end();
      return;
    }
    if (path !== "/mcp") {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "POST") {
      // Stateless: no stream to open and no session to end.
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    // Stateless, one server per request: nothing outlives the answer.
    const mcp = this.mcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    response.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(500).end();
    }
  }

  private mcpServer(): McpServer {
    const server = new McpServer(
      { name: DSH_TOOL_SERVER, version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => {
      this.listed = true;
      return {
        tools: [...this.byName.values()].map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters as { type: "object"; properties?: Record<string, object> },
        })),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request) =>
      this.call(request.params.name, request.params.arguments ?? {}),
    );
    return server;
  }

  /** One call: checked against the tool's own schema, then run to its real answer. */
  async call(name: string, args: unknown): Promise<CallToolResult> {
    const tool = this.byName.get(name);
    // i18n-exempt: a tool error served only to the crewmate's model
    if (!tool) return this.answer(name, `There is no tool named ${name}.`, true);
    const checked = validateToolArgs(tool, args);
    if (!checked.ok) return this.answer(name, checked.message, true);
    try {
      const output = await tool.run(checked.data);
      this.onCall?.({ name, isError: false });
      return { content: toolContent(output) };
    } catch (caught) {
      return this.answer(name, caught instanceof Error ? caught.message : String(caught), true);
    }
  }

  private answer(name: string, text: string, isError: boolean): CallToolResult {
    this.onCall?.({ name, isError });
    return { content: [{ type: "text", text }], isError };
  }
}
