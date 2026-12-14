import type { GateAction, GateVerdict } from "@shared/actionGate";
import { describe, expect, it, vi } from "vitest";
import { CrewGate } from "../antigravity/crewHooks";
import { wireCall } from "../hooks/hookWire";
import { acpPass } from "../policy/actionKinds";
import { actionKey } from "../policy/actionOrder";
import { GROK_GATE, grokAppToolCall, grokHooked, grokLocated } from "./cursorAgentGate";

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

// A person's hooks read each call as Claude Code names it (docs/hooks.md,
// "The wire"), so a hook written for Claude Code meets a Cursor crewmate's
// writes under the same name and fields. The write is Grok Build
// 2.0.15's permission question from the live gate check.
describe("grokHooked", () => {
  const cwd = "/work/project";
  const hooked = (call: Record<string, unknown>) =>
    wireCall("cursor-agent", cwd, "tool", grokHooked(call));

  it("names a whole-file write Write, with the file and its content", () => {
    expect(
      hooked({
        toolCallId: "toolu_1",
        kind: "edit",
        title: "Write `/work/project/notes.txt`",
        rawInput: { variant: "Write", file_path: "/work/project/notes.txt", content: "HERON\n" },
      }),
    ).toEqual({
      tool: "Write",
      input: { file_path: "/work/project/notes.txt", content: "HERON\n" },
    });
  });
});

// A call the gate refused never runs, yet Grok Build 2.0.15 still reports it
// done, failed and marked `toolNotRun` (the live gate check), so the gate must
// keep it from the person's after-call hooks.
describe("a Cursor crewmate's gate on a refused call", () => {
  const options = [
    { optionId: "allow-once", name: "allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "reject once", kind: "reject_once" },
  ];
  const shell = (toolCallId: string, command: string) => ({
    toolCallId,
    kind: "execute",
    title: `Execute \`${command}\``,
    rawInput: { variant: "Bash", command, is_background: false },
  });
  const gateOver = (run: (action: GateAction) => boolean) =>
    new CrewGate(
      () => ({
        cwd: "/work/project",
        tools: [],
        approval: () => ({ mode: "ask" }),
        actionGate: async (action: GateAction): Promise<GateVerdict> =>
          run(action)
            ? { run: true, step: "consent", key: actionKey(action) }
            : { run: false, step: "ask", key: actionKey(action), text: "Stopped." },
        hooks: {
          runs: () => [
            {
              id: "after-hook",
              name: "Claude Code user settings: hook",
              event: "PostToolUse",
              matcher: "Bash",
              timeout: 10,
              parts: ["cat >/dev/null; exit 2"],
              files: [],
            },
          ],
          context: { copies: undefined, owner: "task-1" },
        },
      }),
      GROK_GATE,
    );

  it("runs no after-call hook on a call it refused, and runs them on a call it allowed", async () => {
    const gate = gateOver((action) => action.input.includes("allowed"));
    const after = vi.spyOn(gate, "after").mockResolvedValue({ fails: false });
    const refused = shell("toolu_refused", "touch notes.txt");
    expect(await gate.answer(refused, options)).toMatchObject({
      outcome: { optionId: "reject-once" },
    });
    gate.began("toolu_refused", refused);
    gate.ended("toolu_refused", "", () => {});
    expect(after).not.toHaveBeenCalled();

    const allowed = shell("toolu_allowed", "touch allowed.txt");
    expect(await gate.answer(allowed, options)).toMatchObject({
      outcome: { optionId: "allow-once" },
    });
    gate.began("toolu_allowed", allowed);
    gate.ended("toolu_allowed", "", () => {});
    expect(after).toHaveBeenCalledTimes(1);
  });
});

// Grok Build 2.0.15 asks about an edit with no `locations`, naming its file
// only in `rawInput` (the live gate check). The file an allowed edit writes
// must reach the personal workspace's writer record, read from the same
// call the gate classified, so another task's commit leaves that folder be.
describe("a Cursor crewmate's gate on an allowed edit", () => {
  const options = [
    { optionId: "allow-once", name: "allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "reject once", kind: "reject_once" },
  ];

  it("tells the workspace the file an edit writes, named only in its rawInput", async () => {
    const edits: string[] = [];
    const gate = new CrewGate(
      () => ({
        cwd: "/work/project",
        tools: [],
        approval: () => ({ mode: "ask" }),
        actionGate: async (action: GateAction): Promise<GateVerdict> => ({
          run: true,
          step: "consent",
          key: actionKey(action),
        }),
        edits: (path) => edits.push(path),
      }),
      GROK_GATE,
    );
    const write = {
      toolCallId: "toolu_write",
      kind: "edit",
      title: "Write notes.txt",
      rawInput: {
        variant: "Write",
        file_path: "/work/project/panels/half-built/notes.txt",
        content: "HERON\n",
      },
    };
    expect(await gate.answer(write, options)).toMatchObject({
      outcome: { optionId: "allow-once" },
    });
    expect(edits).toEqual(["panels/half-built/notes.txt"]);
  });
});
