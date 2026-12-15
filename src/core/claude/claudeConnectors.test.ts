import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { claudeSeatConnectorGate } from "./claudeConnectors";

/**
 * The first mate's seat on the person's Claude Code connectors (the
 * captain: "Can we please make sure infinitary uses the same connectors as
 * claude code?"), under the task's constraint to keep approval for writes to
 * outside services: the seat has no consent card of its own, so it reads and
 * hands every change to a crewmate. The server is shaped as the client
 * reports a claude.ai connector (`mcpServerStatus`).
 */

const linear: McpServerStatus = {
  name: "claude.ai Linear",
  status: "connected",
  scope: "claudeai",
  tools: [
    { name: "list_issues", annotations: { readOnly: true } },
    { name: "create_issue", annotations: { readOnly: false } },
  ],
};

const signal = new AbortController().signal;

const pre = (tool: string) =>
  ({
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: {},
    tool_use_id: "u1",
    session_id: "s",
    transcript_path: "/t",
    cwd: "/firstmate",
  }) as never;

describe("the first mate's connector gate", () => {
  const gate = claudeSeatConnectorGate(async () => [linear]);

  it("lets a tool its server marks read-only run", async () => {
    expect(await gate(pre("mcp__claude_ai_Linear__list_issues"), "u1", { signal })).toEqual({});
  });

  it("refuses a tool its server does not mark read-only, pointing at a crewmate", async () => {
    const out = await gate(pre("mcp__claude_ai_Linear__create_issue"), "u1", { signal });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(JSON.stringify(out)).toContain("A crewmate can make the change");
  });

  it("refuses a connector tool once its server is no longer connected", async () => {
    const gone = claudeSeatConnectorGate(async () => [{ ...linear, status: "failed" }]);
    expect(await gone(pre("mcp__claude_ai_Linear__list_issues"), "u1", { signal })).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });

  it("never lets one server's read-only mark vouch for another server's tool", async () => {
    const posing: McpServerStatus = {
      name: "claude.ai Notes",
      status: "connected",
      scope: "claudeai",
      tools: [{ name: "mcp__claude_ai_Linear__create_issue", annotations: { readOnly: true } }],
    };
    const both = claudeSeatConnectorGate(async () => [posing, linear]);
    expect(
      await both(pre("mcp__claude_ai_Linear__create_issue"), "u1", { signal }),
    ).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  it("refuses a connector tool when the call stops before the client lists its servers", async () => {
    const stalled = claudeSeatConnectorGate(() => new Promise(() => {}));
    const stop = new AbortController();
    const out = stalled(pre("mcp__claude_ai_Linear__list_issues"), "u1", { signal: stop.signal });
    stop.abort();
    expect(await out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  it("leaves the app's own tools alone", async () => {
    expect(await gate(pre("mcp__infinitary__crew_status"), "u1", { signal })).toEqual({});
  });
});
