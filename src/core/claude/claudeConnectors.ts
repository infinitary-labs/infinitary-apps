import type { HookCallback, McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_SEAT_TOOL_SERVER } from "../storage/sessionReader";

/**
 * A Claude crewmate's share of the person's Claude Code connectors
 * (docs/personal-resources.md, "Claude Code connectors"): with Global
 * instructions and skills on, the client mounts the account's claude.ai
 * connectors beside the app's own tool server (`claudeSessionOptions`), and
 * the action gate holds each of their calls for the captain's yes unless the
 * server marks the tool read-only.
 */

/** Reads the client's MCP servers as it reports them now, tools and marks included. */
export type ClaudeConnectorStatus = () => Promise<readonly McpServerStatus[]>;

const APP_TOOL_PREFIX = `mcp__${CLAUDE_SEAT_TOOL_SERVER}__`;

/** Whether a call names a tool of an MCP server other than the app's own. */
export function claudeConnectorTool(tool: string): boolean {
  return tool.startsWith("mcp__") && !tool.startsWith(APP_TOOL_PREFIX);
}

/**
 * The name the client serves a server's tool under: `mcp__`, the server's
 * name with every character outside letters, digits, `_` and `-` made `_`,
 * then `__` and the tool's own name (`claude.ai Slack` serves
 * `mcp__claude_ai_Slack__<tool>`).
 */
export function claudeConnectorToolName(server: string, tool: string): string {
  return `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, "_")}__${tool}`;
}

/**
 * The first mate's own gate on the person's connectors: it has no action
 * gate and no consent card of its own, so it runs a connector tool its server
 * marks read-only and refuses every other, with words that hand the change
 * to a crewmate, whose action gate holds it for the captain's yes.
 */
export function claudeSeatConnectorGate(status: ClaudeConnectorStatus): HookCallback {
  return async (hookInput) => {
    if (hookInput.hook_event_name !== "PreToolUse") return {};
    const tool = hookInput.tool_name;
    if (!claudeConnectorTool(tool) || (await claudeConnectorReadOnly(status, tool))) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          // i18n-exempt: served to the first mate's model, never shown
          "This tool of the captain's Claude Code connectors is not marked read-only, so you do not call it yourself. A crewmate can make the change: its action gate asks the captain's yes for the exact call first.",
      },
    };
  };
}

/**
 * Whether the connected server serving `tool` marks it read-only. A tool no
 * connected server lists, a status the client cannot give, and a tool with
 * no mark all read as not read-only, so their calls wait for the captain.
 */
export async function claudeConnectorReadOnly(
  status: ClaudeConnectorStatus | undefined,
  tool: string,
): Promise<boolean> {
  if (!status) return false;
  let servers: readonly McpServerStatus[];
  try {
    servers = await status();
  } catch {
    return false;
  }
  return servers.some(
    (server) =>
      server.status === "connected" &&
      (server.tools ?? []).some(
        (each) =>
          (each.name === tool || claudeConnectorToolName(server.name, each.name) === tool) &&
          each.annotations?.readOnly === true,
      ),
  );
}
