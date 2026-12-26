import { describe, expect, it, vi } from "vitest";
import type { SessionBinding, TaskShell } from "../session/session";
import { WAIT_FOR_TOOL_NAME } from "../waits/conditionWait";
import { conversationHostedTools } from "./besideHosted";

/** A conversation on a computer that runs work, with the home unanswered here. */
function host(runWait?: Parameters<typeof conversationHostedTools>[0]["runWait"]) {
  const binding: SessionBinding = { backend: "claude", accountId: "account-1" };
  return {
    runWait,
    factories: {},
    bind: async () => binding,
  };
}

const spec = {
  tools: [WAIT_FOR_TOOL_NAME],
  model: undefined,
  providerSearch: undefined,
  binding: { project: null },
};

const input = {
  ask: vi.fn(async () => {
    throw new Error("the wait should not ask the home");
  }),
  log: vi.fn(),
  taskId: "task-wait",
  binding: { backend: "claude" as const, accountId: "account-1" },
  cwd: "/work/task-wait",
  taskFolder: "/work/task-wait",
};

describe("hosted wait_for on a computer that runs work", () => {
  // Intent: issue #2721 - a computer that runs work runs wait_for beside the
  // crewmate as a background job of its own shell, so runsHere is true and the
  // callback carries the shell and cwd the conversation runs with.
  it("runs wait_for here in the conversation's shell when the host supplies runWait", async () => {
    const shell: TaskShell = { env: { TASK_KEY: "task-wait" }, path: ["/app/axi-bin"] };
    const runWait = vi.fn(async () => ({ kind: "job" as const, jobId: "1234abcd", tail: "" }));
    const hosted = conversationHostedTools(host(runWait), spec, { ...input, shell: () => shell });
    expect(hosted.runsHere(WAIT_FOR_TOOL_NAME)).toBe(true);
    expect(hosted.runsHere("web_search")).toBe(false);
    const wait = hosted.callbacks.onWaitFor;
    expect(wait).toBeDefined();
    await expect(
      wait?.({ kind: "file", path: "/work/ready", timeoutSeconds: 30 }),
    ).resolves.toContain("Waiting in background job 1234abcd");
    expect(runWait).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "task-wait",
        cwd: "/work/task-wait",
        background: true,
        selfWaking: true,
        shell,
      }),
    );
    expect(hosted.providerSearch).toBeUndefined();
  });

  // Intent: docs/agents-reach.md and issue #2721 - a fenced (unsafe data reader)
  // conversation has no shell here, so it is not offered wait_for.
  it("does not run wait_for here when fenced or when the host has no runner", () => {
    const runWait = vi.fn(async () => ({ kind: "job" as const, jobId: "1234abcd", tail: "" }));
    const fenced = conversationHostedTools(host(runWait), { ...spec, fenced: true }, input);
    expect(fenced.runsHere(WAIT_FOR_TOOL_NAME)).toBe(false);
    expect(fenced.callbacks.onWaitFor).toBeUndefined();
    const absent = conversationHostedTools(host(undefined), spec, input);
    expect(absent.runsHere(WAIT_FOR_TOOL_NAME)).toBe(false);
    expect(absent.callbacks.onWaitFor).toBeUndefined();
  });
});
