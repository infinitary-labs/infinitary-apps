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

/**
 * How long a gate waits for the client's server list: the hook's own timeout
 * runs for weeks, so a stalled control request would otherwise hang the turn.
 */
const STATUS_WAIT_MS = 5_000;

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
  return async (hookInput, _toolUseId, options) => {
    if (hookInput.hook_event_name !== "PreToolUse") return {};
    const tool = hookInput.tool_name;
    if (
      !claudeConnectorTool(tool) ||
      (await claudeConnectorReadOnly(status, tool, options.signal))
    )
      return {};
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
 * connected server lists, a status the client cannot give within
 * `STATUS_WAIT_MS` or before the call is stopped, and a tool with no mark all
 * read as not read-only, so their calls wait for the captain. Only the server
 * whose name prefixes `tool` answers for it, so one server's read-only tool
 * never vouches for another server's tool of the same name.
 */
export async function claudeConnectorReadOnly(
  status: ClaudeConnectorStatus | undefined,
  tool: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!status) return false;
  const stop = AbortSignal.any([
    AbortSignal.timeout(STATUS_WAIT_MS),
    ...(signal ? [signal] : []),
  ]);
  let servers: readonly McpServerStatus[];
  try {
    servers = await Promise.race([
      status(),
      new Promise<never>((_, reject) => {
        if (stop.aborted) reject(stop.reason);
        stop.addEventListener("abort", () => reject(stop.reason), { once: true });
      }),
    ]);
  } catch {
    return false;
  }
  return servers.some((server) => {
    const prefix = claudeConnectorToolName(server.name, "");
    return (
      server.status === "connected" &&
      tool.startsWith(prefix) &&
      (server.tools ?? []).some(
        (each) =>
          (each.name === tool || prefix + each.name === tool) &&
          each.annotations?.readOnly === true,
      )
    );
  });
}
