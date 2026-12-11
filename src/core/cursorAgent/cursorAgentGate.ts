import { isRecord } from "../acp/acpConnection";
import type { CrewGateShape } from "../antigravity/crewHooks";
import { CLAUDE_SEAT_TOOL_SERVER } from "../storage/sessionReader";

type Json = Record<string, unknown>;

/**
 * How Grok Build names an MCP tool, after its server: `infinitary__report`.
 * Its rule matcher names tools the same way (`MCPTool(server__tool)`).
 */
const APP_TOOL_PREFIX = `${CLAUDE_SEAT_TOOL_SERVER}__`;

/**
 * Whether a permission question's call is one of the session's own app
 * tools. Grok Build runs an MCP tool through its own `use_tool`, asking with
 * the protocol's kind `other` and a `rawInput` of variant `MCPTool` naming
 * the tool it runs in `tool_name`; the program runs exactly the tool named
 * there, so the call is the app's own only when that name is one of the
 * session's tools after the app's server. The title is the model's words and
 * never counts.
 */
export function grokAppToolCall(call: Json, own: ReadonlySet<string>): boolean {
  if (call.kind !== "other") return false;
  const raw = isRecord(call.rawInput) ? call.rawInput : {};
  if (raw.variant !== "MCPTool" || typeof raw.tool_name !== "string") return false;
  const name = raw.tool_name;
  return name.startsWith(APP_TOOL_PREFIX) && own.has(name.slice(APP_TOOL_PREFIX.length));
}

/**
 * The tool a call is recorded and keyed under: the MCP tool `use_tool`
 * runs, else the program's own tool name (`run_terminal_command`), else the
 * protocol's kind.
 */
export function grokGateTool(call: Json): string {
  const raw = isRecord(call.rawInput) ? call.rawInput : {};
  if (raw.variant === "MCPTool" && typeof raw.tool_name === "string" && raw.tool_name !== "")
    return raw.tool_name;
  const meta = isRecord(call._meta) ? call._meta : {};
  const tool = isRecord(meta["x.ai/tool"]) ? meta["x.ai/tool"] : {};
  if (typeof tool.name === "string" && tool.name !== "") return tool.name;
  return typeof call.kind === "string" && call.kind !== "" ? call.kind : "tool";
}

/** The `rawInput` fields Grok Build's file tools name the file they write in. */
const EDIT_PATH_FIELDS = ["file_path", "path", "target_file"] as const;

/**
 * An edit question as the gate's first step reads it. Grok Build 2.0.15
 * sends its permission questions without `locations`, so an edit's path
 * comes from the file its tool writes, named in its `rawInput`; with none
 * there the edit is read as having no path, and never passes.
 */
export function grokLocated(call: Json): Json {
  if (call.kind !== "edit" || (Array.isArray(call.locations) && call.locations.length > 0))
    return call;
  const raw = isRecord(call.rawInput) ? call.rawInput : {};
  const path = EDIT_PATH_FIELDS.map((field) => raw[field]).find(
    (value): value is string => typeof value === "string" && value !== "",
  );
  return path ? { ...call, locations: [{ path }] } : call;
}

/**
 * A call as a person's hooks read it (docs/hooks.md, "The wire"). An MCP
 * tool `use_tool` runs is named after its server as Claude Code names one,
 * `mcp__<server>__<tool>`, with the tool's own arguments, and the app's own
 * tools in the form the hook wire reads as the app's; any other call is read
 * by its kind and the file it writes.
 */
export function grokHooked(call: Json): Json {
  const raw = isRecord(call.rawInput) ? call.rawInput : {};
  if (call.kind === "edit" && raw.variant === "Write") {
    // The hook wire names a whole-file write Write by the field Antigravity
    // gives its content, `CodeContent`; Grok Build gives it as `content`.
    const { variant: _variant, content, ...fields } = raw;
    return grokLocated({ ...call, rawInput: { ...fields, CodeContent: content } });
  }
  if (raw.variant !== "MCPTool" || typeof raw.tool_name !== "string") return grokLocated(call);
  const [server = "", ...rest] = raw.tool_name.split("__");
  const tool = rest.join("__");
  const name =
    server === CLAUDE_SEAT_TOOL_SERVER
      ? `mcp_${CLAUDE_SEAT_TOOL_SERVER}_${tool}`
      : `mcp__${server}__${tool}`;
  return { ...call, name, rawInput: isRecord(raw.tool_input) ? raw.tool_input : {} };
}

/**
 * Grok Build's questions to the action gate (docs/action-gate.md, "Cursor").
 * The program asks before every command, edit, MCP tool and web fetch, by
 * the ask rules the account's config holds (`cursorAgentConfig`).
 */
export const GROK_GATE: CrewGateShape = {
  runtime: "cursor-agent",
  tool: grokGateTool,
  appTool: grokAppToolCall,
  located: grokLocated,
  hooked: grokHooked,
};
