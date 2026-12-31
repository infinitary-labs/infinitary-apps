import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createDshSessionTool, START_DSH_SESSION_TOOL } from "./dshSessionTools";

/** A stand-in DSH SDK runtime that answers the handshake and titles the session. */
function fakeDsh(logPath: string): string {
  const dir = scratchDir("dsh-tool-fake-");
  const script = join(dir, "fake-dsh.mjs");
  writeFileSync(
    script,
    `
import readline from "node:readline";
import { writeFileSync } from "node:fs";
const logPath = ${JSON.stringify(logPath)};
const log = (entry) => writeFileSync(logPath, JSON.stringify(entry) + String.fromCharCode(10), { flag: "a" });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const message = JSON.parse(line);
  log({ method: message.method, params: message.params });
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { serverInfo: { name: "deepseek-harness-sdk-runtime", version: "0.0.1" } } });
    return;
  }
  if (message.method === "session/query") {
    const sessionId = message.params.sessionId;
    send({ jsonrpc: "2.0", id: message.id, result: { kind: "prompt", messageId: "m-1" } });
    send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type: "session/title", seq: 1, time: 1, data: { title: "Tidy the dotfiles" } } } });
    setTimeout(() => send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type: "turn/end", seq: 2, time: 2, data: { turn: 1, reason: { kind: "completed" } } } } }), 30);
  }
});
rl.on("close", () => process.exit(0));
`,
  );
  return script;
}

const lookup = (project: string) =>
  project === "code" || project === "r-code"
    ? { name: "code", path: "/home/someone/code" }
    : project === "personal"
      ? { name: "personal", path: "/home/someone/fleet/personal" }
      : undefined;

describe("the first mate's start_dsh_session tool", () => {
  it("starts a DSH session in the project named and answers with its id and title", async () => {
    const logPath = join(scratchDir("dsh-tool-log-"), "log.jsonl");
    const script = fakeDsh(logPath);
    const tool = createDshSessionTool(lookup, {
      command: async () => ({ command: process.execPath, args: [script] }),
      defaultModel: async () => "deepseek-official/deepseek-flash",
      titleWaitMs: 2000,
    });
    expect(tool.name).toBe(START_DSH_SESSION_TOOL);
    const out = await tool.run({ prompt: "Tidy the dotfiles", project: "code" });
    const text = (out as { text: string }).text;
    expect(text).toContain("session_id: session-");
    expect(text).toContain("title: Tidy the dotfiles");
    expect(text).toContain("project: code");
    expect(text).toContain("model: deepseek-official/deepseek-flash");
    const log = readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });
    expect(log[0]?.params).toMatchObject({
      cwd: "/home/someone/code",
      provider: "deepseek-official",
    });
  });

  it("starts in the personal workspace when no project is named, and takes a dsh model key", async () => {
    const logPath = join(scratchDir("dsh-tool-log-"), "log.jsonl");
    const script = fakeDsh(logPath);
    const tool = createDshSessionTool(lookup, {
      command: async () => ({ command: process.execPath, args: [script] }),
      titleWaitMs: 2000,
    });
    const out = await tool.run({ prompt: "Tidy the dotfiles", model: "dsh/fireworks/accounts/x" });
    const text = (out as { text: string }).text;
    expect(text).toContain("project: personal");
    expect(text).toContain("model: fireworks/accounts/x");
  });

  it("refuses an unknown project and an empty prompt", async () => {
    const tool = createDshSessionTool(lookup, {
      command: async () => ({ command: "dsh", args: [] }),
      defaultModel: async () => "a/b",
    });
    await expect(tool.run({ prompt: "x", project: "nowhere" })).rejects.toThrow(
      /No project "nowhere"/,
    );
    await expect(tool.run({ prompt: "   " })).rejects.toThrow(/needs a prompt/);
  });
});
