import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { afterAll, describe, expect, it } from "vitest";
import { CrewGate } from "../antigravity/crewHooks";
import { claudeActionGate } from "../claude/claudeActionGate";
import { gatePiCalls } from "../pi/piGate";
import { actionKey } from "../policy/actionOrder";
import type { SessionSpec } from "../session/session";

/**
 * INF-11292's approved plan, part personal-hooks: "with Hooks on, a
 * crewmate on Claude, a Pi model and Antigravity is stopped before a call a
 * turned-on hook denies, reads an after-call hook's words in that call's
 * result", through each runtime's own entry points: Claude's PreToolUse and
 * PostToolUse, Pi's beforeToolCall and afterToolCall, and Antigravity's
 * permission ask and the app's after-call run. Each hook is a real shell
 * command reading Claude Code's input; the home answers Full access.
 */

const work = mkdtempSync(join(tmpdir(), "inf-hook-runtimes-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Refuses a bulk delete, read from Claude Code's input whatever the runtime named the call. */
const GUARD: HookRun = {
  id: "user-guard",
  name: "Claude Code user settings: guard",
  event: "PreToolUse",
  matcher: "Bash",
  timeout: 10,
  parts: [
    `input=$(cat); case "$input" in *'"tool_name":"Bash"'*'rm -rf'*) echo "no bulk deletes" >&2; exit 2;; esac; exit 0`,
  ],
  files: [],
};

/** A type check after every edit that fails, as the issue's second commenter describes. */
const CHECK: HookRun = {
  id: "user-check",
  name: "Claude Code user settings: check",
  event: "PostToolUse",
  matcher: "Edit|Write",
  timeout: 10,
  parts: [`cat >/dev/null; echo "type check failed: 3 errors" >&2; exit 2`],
  files: [],
};

const hooks: NonNullable<SessionSpec["hooks"]> = {
  runs: () => [GUARD, CHECK],
  context: { copies: undefined, owner: "task-1" },
};

/** The home's gate under Full access: it runs what it is asked, and keeps each ask. */
function home() {
  const asked: GateAction[] = [];
  const ask = async (action: GateAction): Promise<GateVerdict> => {
    asked.push(action);
    // A hook's stop is the home's stop too; anything else runs under Full access.
    if (action.hook && action.hook.answer !== "fail-result")
      return {
        run: false,
        step: "hook",
        key: actionKey(action),
        text: `stopped: ${action.hook.words}`,
      };
    return { run: true, step: "full", key: actionKey(action) };
  };
  return { asked, ask };
}

const signal = new AbortController().signal;

describe("Claude", () => {
  const pre = (tool: string, input: unknown) => ({
    hook_event_name: "PreToolUse" as const,
    tool_name: tool,
    tool_input: input,
    tool_use_id: "u1",
    session_id: "s",
    transcript_path: "/t",
    cwd: work,
  });

  it("denies a call a hook denies, and lets another through", async () => {
    const { ask, asked } = home();
    const gate = claudeActionGate({
      cwd: work,
      approval: () => ({ mode: "full" }),
      ask,
      clientMode: () => "bypassPermissions",
      hooks: { ...hooks, sessionId: () => "s" },
    });
    const out = await gate.hook(pre("Bash", { command: "rm -rf build" }) as never, "u1", {
      signal,
    });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(JSON.stringify(out)).toContain("no bulk deletes");
    expect(asked[0]?.hook).toMatchObject({ answer: "deny" });
    expect(await gate.hook(pre("Bash", { command: "ls" }) as never, "u2", { signal })).toEqual({});
  });

  it("gives the model an after-call hook's words with the call's result", async () => {
    const { ask } = home();
    const gate = claudeActionGate({
      cwd: work,
      approval: () => ({ mode: "full" }),
      ask,
      clientMode: () => "bypassPermissions",
      hooks: { ...hooks, sessionId: () => "s" },
    });
    const out = await gate.after(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: join(work, "a.ts"), old_string: "a", new_string: "b" },
        tool_response: {},
        tool_use_id: "u3",
        session_id: "s",
        transcript_path: "/t",
        cwd: work,
      } as never,
      "u3",
      { signal },
    );
    expect(out).toMatchObject({ decision: "block" });
    expect(JSON.stringify(out)).toContain("type check failed: 3 errors");
  });
});

describe("Pi", () => {
  type Before = (context: unknown, signal?: AbortSignal) => Promise<unknown>;
  function agent() {
    const runtime: { beforeToolCall?: Before; afterToolCall?: Before } = {};
    const { ask, asked } = home();
    gatePiCalls(
      { agent: runtime as never, sessionId: "s" },
      {
        cwd: work,
        tools: [],
        approval: () => ({ mode: "full" }),
        actionGate: ask,
        hooks,
      },
    );
    return { runtime, asked };
  }

  it("blocks a shell call a hook denies, with the gate's words", async () => {
    const { runtime } = agent();
    const blocked = await runtime.beforeToolCall?.({
      toolCall: { name: "bash" },
      args: { command: "rm -rf build" },
    });
    expect(blocked).toMatchObject({ block: true });
    expect(JSON.stringify(blocked)).toContain("no bulk deletes");
    expect(
      await runtime.beforeToolCall?.({ toolCall: { name: "bash" }, args: { command: "ls" } }),
    ).toBeUndefined();
  });

  it("fails an edit's result with an after-call hook's words", async () => {
    const { runtime, asked } = agent();
    const result = await runtime.afterToolCall?.({
      toolCall: { name: "edit" },
      args: { path: "a.ts", oldText: "a", newText: "b" },
      result: { content: [{ type: "text", text: "edited" }], isError: false },
    });
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain("edited");
    expect(JSON.stringify(result)).toContain("type check failed: 3 errors");
    expect(asked.at(-1)?.hook).toMatchObject({ answer: "fail-result" });
  });
});

describe("Antigravity", () => {
  const OPTIONS = [
    { kind: "allow_once", optionId: "yes" },
    { kind: "reject_once", optionId: "no" },
  ];
  function crew() {
    const { ask } = home();
    return new CrewGate(() => ({
      cwd: work,
      approval: () => ({ mode: "full" }),
      actionGate: ask,
      hooks,
      sessionId: "s",
    }));
  }

  it("rejects a command a hook denies, and its words lead the next prompt", async () => {
    const gate = crew();
    const call = {
      name: "run_command",
      kind: "execute",
      rawInput: { CommandLine: "rm -rf build" },
    };
    expect(await gate.answer(call, OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "no" },
    });
    expect(JSON.stringify(gate.words())).toContain("no bulk deletes");
    const ls = { name: "run_command", kind: "execute", rawInput: { CommandLine: "ls" } };
    expect(await gate.answer(ls, OPTIONS)).toEqual({
      outcome: { outcome: "selected", optionId: "yes" },
    });
  });

  it("ends the turn on a finished edit an after-call hook fails, with its words in the next prompt", async () => {
    const gate = crew();
    const edit = {
      name: "replace_file_content",
      kind: "edit",
      rawInput: { TargetFile: join(work, "a.ts") },
    };
    gate.began("c1", edit);
    const ended = new Promise<void>((resolve) => gate.ended("c1", "edited", resolve));
    await ended;
    expect(JSON.stringify(gate.words())).toContain("type check failed: 3 errors");
  });
});
