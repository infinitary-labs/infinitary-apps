import { isRecord } from "../acp/acpConnection";
import { pickOption } from "../antigravity/crewHooks";
import { acpPass, gateAction } from "../policy/actionKinds";
import { gateCall } from "../policy/gateCall";
import type { SessionSpec } from "../session/session";
import { CLAUDE_SEAT_TOOL_SERVER } from "../storage/sessionReader";

type Json = Record<string, unknown>;
type Answer = ReturnType<typeof pickOption>;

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

/**
 * The action gate's answers to a Cursor crewmate's program
 * (docs/action-gate.md, "Cursor"). The program asks before every command,
 * edit, MCP tool and web fetch, by the ask rules the account's config holds
 * (`cursorAgentConfig`), and each question is answered allow-once or
 * reject-once, never always: a remembered grant would skip the gate on the
 * next such call and leave rules behind in the program's folder.
 */
export class CursorAgentGate {
  /**
   * The gate's words for each call it stopped since the last prompt went
   * out: the protocol's rejection carries none, so they head the next one.
   */
  private stopped: string[] = [];

  constructor(
    private readonly spec: () => Pick<SessionSpec, "cwd" | "approval" | "actionGate" | "tools">,
  ) {}

  async answer(toolCall: unknown, options: readonly Json[]): Promise<Answer> {
    const call = isRecord(toolCall) ? toolCall : {};
    const spec = this.spec();
    const verdict = await gateCall(
      spec.approval?.(),
      spec.actionGate,
      gateAction(
        "cursor-agent",
        grokGateTool(call),
        call.rawInput ?? {},
        acpPass(
          spec.cwd,
          call,
          grokAppToolCall(call, new Set(spec.tools.map((each) => each.name))),
        ),
      ),
    );
    if (verdict.run) return pickOption(options, "allow_once");
    if (verdict.text) this.stopped.push(verdict.text);
    return pickOption(options, "reject_once");
  }

  /** The next prompt's block of the words held since the last one, ending in a blank line. */
  words(): Json[] {
    const stopped = this.stopped.splice(0);
    return stopped.length > 0 ? [{ type: "text", text: `${stopped.join("\n\n")}\n\n` }] : [];
  }
}
