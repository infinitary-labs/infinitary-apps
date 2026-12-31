import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startDshSession } from "./dshSessionStart";

/**
 * A stand-in DSH SDK runtime: answers `initialize` and `session/query`,
 * sends the session's title and its turn's end, and exits when its stdin
 * closes (as the DSH runtime does).
 */
function fakeDsh(logPath: string): string {
  const dir = scratchDir("dsh-start-fake-");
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
    send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type: "turn/start", seq: 1, time: 1, data: { turn: 1 } } } });
    send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type: "session/title", seq: 2, time: 2, data: { title: "Wireless ADB connection" } } } });
    setTimeout(() => {
      send({ jsonrpc: "2.0", method: "session.event", params: { sessionId, event: { type: "turn/end", seq: 3, time: 3, data: { turn: 1, reason: { kind: "completed" } } } } });
      send({ jsonrpc: "2.0", method: "session.status", params: { sessionId, status: "idle" } });
    }, 50);
  }
});
rl.on("close", () => { log({ closed: true }); process.exit(0); });
`,
  );
  return script;
}

const readLog = (path: string) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("starting a DeepSeek Harness session", () => {
  it("creates a DSH session with the prompt on the model asked for, and reads its title", async () => {
    const logPath = join(scratchDir("dsh-start-log-"), "log.jsonl");
    const script = fakeDsh(logPath);
    const started = await startDshSession(
      {
        prompt: "Connect the tablet over wireless ADB",
        cwd: "/home/someone/code",
        model: "deepseek-official/deepseek-flash",
      },
      { command: async () => ({ command: process.execPath, args: [script] }), titleWaitMs: 2000 },
    );
    expect(started.id).toMatch(/^session-[0-9a-f-]{36}$/);
    expect(started.title).toBe("Wireless ADB connection");
    expect(started.cwd).toBe("/home/someone/code");
    expect(started.model).toBe("deepseek-official/deepseek-flash");
    const log = readLog(logPath);
    expect(log[0]).toMatchObject({
      method: "initialize",
      params: { cwd: "/home/someone/code", provider: "deepseek-official", model: "deepseek-flash" },
    });
    expect(log[1]).toMatchObject({
      method: "session/query",
      params: {
        sessionId: started.id,
        contentBlocks: [{ type: "text", text: "Connect the tablet over wireless ADB" }],
      },
    });
    // The runtime closes once the turn ends.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readLog(logPath).some((entry) => entry.closed === true)).toBe(true);
  });

  it("runs on the DSH profile's default model when none is named", async () => {
    const logPath = join(scratchDir("dsh-start-log-"), "log.jsonl");
    const script = fakeDsh(logPath);
    const started = await startDshSession(
      { prompt: "Say ok", cwd: "/tmp" },
      {
        command: async () => ({ command: process.execPath, args: [script] }),
        defaultModel: async () => "deepseek-official/deepseek-flash",
        titleWaitMs: 2000,
      },
    );
    expect(started.model).toBe("deepseek-official/deepseek-flash");
    expect(readLog(logPath)[0]).toMatchObject({
      method: "initialize",
      params: { provider: "deepseek-official", model: "deepseek-flash" },
    });
  });

  it("refuses when no model is named and the DSH profile names no default", async () => {
    await expect(
      startDshSession(
        { prompt: "Say ok", cwd: "/tmp" },
        {
          defaultModel: async () => undefined,
          command: async () => ({ command: "dsh", args: [] }),
        },
      ),
    ).rejects.toThrow(/No DSH model/);
  });
});
