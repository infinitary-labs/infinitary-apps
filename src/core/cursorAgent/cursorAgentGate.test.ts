import { describe, expect, it } from "vitest";
import { acpPass } from "../policy/actionKinds";
import { grokAppToolCall, grokLocated } from "./cursorAgentGate";

// Only the session's own app tools skip the approval mode; every other call
// a Cursor crewmate's program asks about reaches the gate
// (docs/action-gate.md, "Cursor"). The shapes are Grok Build 2.0.15's
// permission questions from a live turn.
const own = new Set(["report", "emit_card", "note_progress"]);

const useTool = (toolName: string, title = toolName) => ({
  kind: "other",
  title,
  rawInput: { variant: "MCPTool", tool_name: toolName, tool_input: {} },
  _meta: { "x.ai/tool": { name: "use_tool", kind: "use_tool" } },
});

describe("grokAppToolCall", () => {
  it("reads an app tool by the tool name use_tool runs, after the app's server", () => {
    expect(grokAppToolCall(useTool("infinitary__note_progress"), own)).toBe(true);
  });

  it("leaves a call to the gate when only its model-written title or arguments name an app tool", () => {
    expect(grokAppToolCall(useTool("chat__post_message", "infinitary__report"), own)).toBe(false);
    expect(
      grokAppToolCall(
        {
          kind: "other",
          title: "infinitary__report",
          rawInput: { tool_name: "infinitary__report", tool_input: {} },
        },
        own,
      ),
    ).toBe(false);
  });

  it("leaves the program's own calls, other servers' tools and unknown app tools to the gate", () => {
    expect(
      grokAppToolCall(
        {
          kind: "execute",
          title: "infinitary__report",
          rawInput: { variant: "MCPTool", tool_name: "infinitary__report" },
        },
        own,
      ),
    ).toBe(false);
    expect(grokAppToolCall(useTool("github__report"), own)).toBe(false);
    expect(grokAppToolCall(useTool("report"), own)).toBe(false);
    expect(grokAppToolCall(useTool("infinitary__delete_everything"), own)).toBe(false);
  });
});

describe("grokLocated", () => {
  const edit = (rawInput: Record<string, unknown>) => ({ kind: "edit", title: "Edit", rawInput });

  it("passes an edit inside the working copy by the file its tool names, with no locations sent", () => {
    expect(acpPass("/work", grokLocated(edit({ file_path: "/work/src/a.ts" })), false)).toBe(
      "edit",
    );
    expect(acpPass("/work", grokLocated(edit({ path: "src/a.ts" })), false)).toBe("edit");
  });

  it("leaves an edit outside the working copy, or naming no file, to the gate", () => {
    expect(
      acpPass("/work", grokLocated(edit({ file_path: "/Users/ada/.zshrc" })), false),
    ).toBeUndefined();
    expect(acpPass("/work", grokLocated(edit({ content: "x" })), false)).toBeUndefined();
  });

  it("keeps the locations the program sent", () => {
    const sent = { ...edit({ file_path: "/work/a.ts" }), locations: [{ path: "/etc/hosts" }] };
    expect(acpPass("/work", grokLocated(sent), false)).toBeUndefined();
  });
});
