import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { gatePiCalls } from "../pi/piGate";
import { VIBE_COMPACTION_OVERFLOW_MESSAGE } from "./compaction";
import { BRIDGE_TOKEN_HEADER, startPiMcpBridge } from "./mcp-bridge";
import { applyBridgeOnlyEnv, createVibeRuntime } from "./provider";
import { modelFromDiscovery } from "./provider-models";
import { parsePersistedVibeSession, VibeSessionPool } from "./provider-session";
import { buildStagedVibeEnv, stageVibeHome } from "./vibe-home";

/**
 * Intent: INA-6's execution path: warm ACP workers, cancel and idle close,
 * persisted Pi-to-Vibe resume, compaction interception, bridge-only profile,
 * per-session MCP bridge security, Pi permission/gate routing, result
 * truncation, and compaction interception with retry. The fake ACP process stands in
 * for vibe-acp and the bridge runs on loopback.
 */

const FAKE = join(import.meta.dirname, "fixtures", "fakeAgent.mjs");

function fakeBin(dir: string, args: string[] = []): string {
  const bin = join(dir, "vibe-acp");
  const extra = args.map((arg) => `"${arg}"`).join(" ");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${extra} "$@"\n`, {
    mode: 0o755,
  });
  chmodSync(bin, 0o755);
  return bin;
}

function scratch(prefix: string): string {
  return scratchDir(prefix);
}

function user(text: string) {
  return { role: "user" as const, content: text, timestamp: Date.now() };
}

function reportJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function lastDoneEvents(stream: AsyncIterable<{ type: string; message?: unknown }>): Promise<{
  stopReason: string;
  content: Array<{ type: string; text?: string; id?: string; name?: string; arguments?: unknown }>;
}> {
  return (async () => {
    let done:
      | {
          stopReason: string;
          content: Array<{
            type: string;
            text?: string;
            id?: string;
            name?: string;
            arguments?: unknown;
          }>;
        }
      | undefined;
    for await (const event of stream) {
      if (event.type === "done") done = event.message as typeof done;
    }
    if (!done) throw new Error("turn produced no done event");
    return done;
  })();
}

describe("Mistral Vibe session lifecycle", () => {
  it("runs turns in a warm worker and reuses its ACP session across prompts", async () => {
    const dir = scratch("infinitary-vibe-turn-");
    const home = join(dir, "vibe-home");
    const spawnLog = join(dir, "spawns.jsonl");
    const report = join(dir, "report.json");
    try {
      const bin = fakeBin(dir, ["--spawn-log", spawnLog, "--report", report]);
      const env = { ...hostEnv(), VIBE_HOME: home, VIBE_ACP_BIN: bin };
      const pool = new VibeSessionPool({ vibeHome: home });
      const { provider } = createVibeRuntime({
        pool,
        env,
        getCwd: () => dir,
        getSettings: () => ({}),
      });
      const model = modelFromDiscovery({
        id: "fake-one",
        name: "Fake one",
        thinkingLevels: ["off", "low", "high"],
      });
      const message = (text: string) => ({
        role: "user" as const,
        content: text,
        timestamp: Date.now(),
      });
      const messages: unknown[] = [];
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("provider has no streamSimple");
      const turn = async (text: string) => {
        messages.push(message(text));
        const stream = streamSimple(model, { messages } as never, {
          sessionId: "pi-session-1",
        });
        let answer = "";
        let done: { message?: { content: unknown[] } } | undefined;
        for await (const event of stream) {
          if (event.type === "done") {
            done = event;
            answer = event.message.content
              .filter((block): block is { type: "text"; text: string } => block.type === "text")
              .map((block) => block.text)
              .join("");
          }
        }
        messages.push({
          role: "assistant",
          content: done?.message?.content ?? [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
          stopReason: "stop",
          timestamp: Date.now(),
        });
        return answer;
      };
      const first = await turn("first");
      const second = await turn("second");
      expect(first.length).toBeGreaterThan(0);
      expect(second.length).toBeGreaterThan(0);
      await pool.reset();
      const spawns = readFileSync(spawnLog, "utf8").trim().split("\n").filter(Boolean);
      expect(spawns).toHaveLength(1);
      expect((reportJson(report).prompts as unknown[]).length).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cancels an in-flight Vibe turn through ACP and drops the warm worker", async () => {
    const dir = scratch("infinitary-vibe-cancel-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_ACP_BIN: process.execPath,
      };
      const pool = new VibeSessionPool({ vibeHome: home });
      const { provider } = createVibeRuntime({
        pool,
        env,
        args: [FAKE, "--behavior", "slow", "--report", report],
        getCwd: () => dir,
        getSettings: () => ({}),
      });
      const model = modelFromDiscovery({
        id: "fake-one",
        name: "Fake one",
        thinkingLevels: ["off", "low"],
      });
      const controller = new AbortController();
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("provider has no streamSimple");
      const stream = streamSimple(
        model,
        { messages: [{ role: "user", content: "Keep going", timestamp: Date.now() }] } as never,
        { signal: controller.signal },
      );
      let sawOutput = false;
      let reason: string | undefined;
      for await (const event of stream) {
        if (event.type === "text_delta" && !sawOutput) {
          sawOutput = true;
          controller.abort();
        }
        if (event.type === "error") reason = event.reason;
      }
      expect(sawOutput).toBe(true);
      expect(reason).toBe("aborted");
      // The fake agent writes its report at process exit, so the file appearing
      // is the aborted worker really having been closed.
      const deadline = Date.now() + 3_000;
      while (!existsSync(report) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(existsSync(report)).toBe(true);
      await pool.reset();
      expect(reportJson(report).cancelReceived).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("closes an idle warm worker and opens a fresh one for the next prompt", async () => {
    const dir = scratch("infinitary-vibe-idle-");
    const home = join(dir, "vibe-home");
    const spawnLog = join(dir, "spawns.jsonl");
    const report = join(dir, "report.json");
    try {
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_ACP_BIN: process.execPath,
      };
      const pool = new VibeSessionPool({ vibeHome: home, idleReapMs: 120 });
      const spec = {
        cwd: dir,
        sessionId: "idle-1",
        model: "fake-one",
        command: process.execPath,
        args: [FAKE, "--spawn-log", spawnLog, "--report", report, "--behavior", "provider-multi"],
        env,
      };
      const first = await pool.runTurn({ ...spec, messages: [user("one")] });
      expect(first.text.length).toBeGreaterThan(0);
      // The fake agent writes its report at process exit, so the file
      // appearing is the worker really having been closed by the idle reap.
      const deadline = Date.now() + 3_000;
      while (!existsSync(report) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(existsSync(report)).toBe(true);
      const second = await pool.runTurn({ ...spec, messages: [user("two")] });
      expect(second.text.length).toBeGreaterThan(0);
      expect(second.reusedSession).toBe(false);
      await pool.reset();
      const spawns = readFileSync(spawnLog, "utf8").trim().split("\n").filter(Boolean);
      expect(spawns).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("restores a completed Vibe sync point in a new pool through session/load", async () => {
    const dir = scratch("infinitary-vibe-resume-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env = { ...hostEnv(), VIBE_HOME: home };
      const records: unknown[] = [];
      const spec = {
        cwd: dir,
        sessionId: "s1",
        model: "fake-one",
        command: process.execPath,
        args: [FAKE, "--behavior", "provider-multi", "--report", report],
        env,
      };
      const firstPool = new VibeSessionPool({
        vibeHome: home,
        onPersist: (record) => {
          records.push(record);
        },
      });
      const firstInput = [user("First question")];
      const first = await firstPool.runTurn({ ...spec, messages: firstInput });
      const answer = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: first.text }],
        timestamp: Date.now(),
      };
      await first.commitSync(answer as never);
      expect(records).toHaveLength(1);
      const parsed = parsePersistedVibeSession(records[0]);
      expect(parsed).toBeTruthy();
      if (!parsed) throw new Error("persisted Vibe session record did not validate");
      await firstPool.reset();
      const secondPool = new VibeSessionPool({ vibeHome: home });
      await secondPool.adoptPersisted(dir, "s1", parsed);
      const secondInput: unknown[] = [...firstInput, answer, user("Second question")];
      const second = await secondPool.runTurn({
        ...spec,
        messages: secondInput as never,
      });
      expect(second.reusedSession).toBe(true);
      await secondPool.reset();
      const agentReport = reportJson(report) as {
        loadSession: { cwd: string; sessionId: string } | null;
        prompts: string[];
      };
      expect(agentReport.loadSession?.cwd).toBe(dir);
      expect(agentReport.loadSession?.sessionId).toBeTruthy();
      expect(agentReport.prompts).toEqual(["Second question"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts fresh with a disclosure when a persisted Vibe session fails to load", async () => {
    const dir = scratch("infinitary-vibe-load-fails-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report-{pid}.json");
    try {
      const env = { ...hostEnv(), VIBE_HOME: home };
      const records: unknown[] = [];
      const firstSpec = {
        cwd: dir,
        sessionId: "s1",
        model: "fake-one",
        command: process.execPath,
        args: [FAKE, "--behavior", "load-fails", "--report", report],
        env,
      };
      const firstPool = new VibeSessionPool({
        vibeHome: home,
        onPersist: (record) => {
          records.push(record);
        },
      });
      const firstInput = [user("First question")];
      const first = await firstPool.runTurn({ ...firstSpec, messages: firstInput });
      const answer = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: first.text }],
        timestamp: Date.now(),
      };
      await first.commitSync(answer as never);
      const parsed = parsePersistedVibeSession(records[0]);
      if (!parsed) throw new Error("persisted Vibe session record did not validate");
      await firstPool.reset();

      const disclosures: Array<{ key: string; message: string }> = [];
      const secondPool = new VibeSessionPool({ vibeHome: home });
      await secondPool.adoptPersisted(dir, "s1", parsed);
      const second = await secondPool.runTurn({
        ...firstSpec,
        messages: [...firstInput, answer, user("Second question")] as never,
        onDisclosure: (disclosure) => disclosures.push(disclosure),
      });
      expect(second.reusedSession).toBe(false);
      expect(second.text.length).toBeGreaterThan(0);
      expect(disclosures.some((d) => d.key === "vibe-resume-fallback")).toBe(true);
      await secondPool.reset();
      let loadReport: { loadSession?: { cwd?: string; sessionId?: string } | null } | undefined;
      let freshReport: { newSession?: { cwd?: string } | null; prompts?: string[] } | undefined;
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const candidates: Array<{
          loadSession?: { cwd?: string; sessionId?: string } | null;
          newSession?: { cwd?: string } | null;
          prompts?: string[];
        }> = [];
        for (const name of readdirSync(dir)) {
          if (!name.startsWith("report-") || !name.endsWith(".json")) continue;
          try {
            candidates.push(reportJson(join(dir, name)) as (typeof candidates)[number]);
          } catch {
            // The child writes its report as it exits; retry incomplete files.
          }
        }
        loadReport = candidates.find((entry) => entry.loadSession?.sessionId);
        freshReport = candidates.find(
          (entry) =>
            entry.newSession?.cwd === dir &&
            entry.prompts?.some((prompt) => prompt.includes("Second question")),
        );
        if (loadReport && freshReport) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(loadReport?.loadSession?.cwd).toBe(dir);
      expect(loadReport?.loadSession?.sessionId).toBe(parsed.sessionId);
      expect(freshReport?.newSession?.cwd).toBe(dir);
      expect(freshReport?.prompts).toHaveLength(1);
      expect(freshReport?.prompts?.[0]).toContain("Second question");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("intercepts Vibe compaction, discloses it and lets Pi retry on a fresh session", async () => {
    const dir = scratch("infinitary-vibe-compaction-");
    const home = join(dir, "vibe-home");
    const spawnLog = join(dir, "spawns.jsonl");
    const firstReport = join(dir, "first-report.json");
    const retryReport = join(dir, "retry-report.json");
    try {
      const env = { ...hostEnv(), VIBE_HOME: home };
      const pool = new VibeSessionPool({ vibeHome: home });
      const disclosures: Array<{ key: string }> = [];
      const spec = {
        cwd: dir,
        sessionId: "compact-1",
        model: "fake-one",
        command: process.execPath,
        args: [
          FAKE,
          "--behavior",
          "vibe-compaction",
          "--spawn-log",
          spawnLog,
          "--report",
          firstReport,
        ],
        env,
        onDisclosure: (disclosure: { key: string }) => disclosures.push(disclosure),
      };
      await expect(pool.runTurn({ ...spec, messages: [user("First try")] })).rejects.toThrow(
        VIBE_COMPACTION_OVERFLOW_MESSAGE,
      );
      expect(disclosures.some((d) => d.key === "vibe-compaction-intercepted")).toBe(true);
      const retry = await pool.runTurn({
        ...spec,
        args: [
          FAKE,
          "--behavior",
          "provider-multi",
          "--spawn-log",
          spawnLog,
          "--report",
          retryReport,
        ],
        messages: [user("Retry after Pi compaction")],
      });
      expect(retry.text.length).toBeGreaterThan(0);
      expect(retry.reusedSession).toBe(false);
      await pool.reset();
      expect(readFileSync(spawnLog, "utf8").trim().split("\n")).toHaveLength(2);
      let cancelSeen = false;
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        try {
          const report = reportJson(firstReport);
          if (report.cancelReceived === true) {
            cancelSeen = true;
            break;
          }
        } catch {
          // Wait for the first fake agent's exit report.
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(cancelSeen).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("turns a Vibe compaction failure code into the same Pi overflow retry signal", async () => {
    const dir = scratch("infinitary-vibe-compact-failed-");
    const home = join(dir, "vibe-home");
    try {
      const pool = new VibeSessionPool({ vibeHome: home });
      const disclosures: Array<{ key: string }> = [];
      await expect(
        pool.runTurn({
          cwd: dir,
          sessionId: "compact-err",
          model: "fake-one",
          command: process.execPath,
          args: [FAKE, "--behavior", "compaction-failed"],
          env: { ...hostEnv(), VIBE_HOME: home },
          messages: [user("Try")],
          onDisclosure: (disclosure) => disclosures.push(disclosure),
        }),
      ).rejects.toThrow(VIBE_COMPACTION_OVERFLOW_MESSAGE);
      expect(disclosures.some((d) => d.key === "vibe-compaction-intercepted")).toBe(true);
      await pool.reset();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("raises Vibe's auto-compact threshold in the account home before a turn", async () => {
    const dir = scratch("infinitary-vibe-compact-threshold-");
    const home = join(dir, "vibe-home");
    try {
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "config.toml"), 'active_model = "fake-one"\n');
      await stageVibeHome({ sourceHome: home, model: "fake-one", autoCompactThreshold: 238_144 });
      await stageVibeHome({ sourceHome: home, model: "fake-one", autoCompactThreshold: 238_144 });
      const config = readFileSync(join(home, "config.toml"), "utf8");
      expect(config.match(/\[\[models\]\]/g)).toHaveLength(1);
      expect(config).toContain("[[models]]");
      expect(config).toContain('alias = "fake-one"');
      expect(config).toContain("auto_compact_threshold = 238144");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("routes a bridged Pi tool through Pi and auto-answers only bridge permission requests", async () => {
    const dir = scratch("infinitary-vibe-gate-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_ACP_BIN: process.execPath,
        // Legacy switches must not reopen Vibe's native tools or approvals.
        PI_VIBE_ACP_BRIDGE: "0",
        PI_VIBE_ACP_BRIDGE_ONLY: "0",
        PI_VIBE_ACP_PERMISSION: "approve",
      };
      const toolDefs = [
        {
          name: "codemode",
          description: "Run code",
          parameters: { type: "object", properties: { code: { type: "string" } } },
        },
      ];
      const pool = new VibeSessionPool({ vibeHome: home });
      const { provider } = createVibeRuntime({
        pool,
        env,
        args: [FAKE, "--behavior", "mcp-tool-parked-permission", "--report", report],
        getCwd: () => dir,
        getSettings: () => ({}),
      });
      const model = modelFromDiscovery({
        id: "fake-one",
        name: "Fake one",
        thinkingLevels: ["off", "low", "high"],
      });
      const system = {
        role: "system" as const,
        content: "Use the tools.",
        toolsAdded: toolDefs,
        timestamp: Date.now(),
      };
      const userMessage = user("run it");
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("provider has no streamSimple");
      const lastDone = async (messages: unknown[]) =>
        lastDoneEvents(streamSimple(model, { messages } as never, {}));
      const first = await lastDone([system, userMessage]);
      expect(first.stopReason).toBe("toolUse");
      const call = first.content.find((block) => block.type === "toolCall");
      expect(call?.name).toBe("codemode");
      expect(call?.arguments).toEqual({ code: "return 42" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const toolResult = {
        role: "toolResult" as const,
        toolCallId: call?.id ?? "",
        toolName: "codemode",
        content: [{ type: "text" as const, text: "42" }],
        isError: false,
        timestamp: Date.now(),
      };
      const second = await lastDone([system, userMessage, first, toolResult]);
      expect(second.stopReason).toBe("stop");
      expect(
        second.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join(""),
      ).toContain("mcp-result:42");
      await pool.reset();
      const agentReport = reportJson(report) as {
        parkedPermissions?: Record<string, string>;
        mcpTools?: string[];
      };
      expect(agentReport.parkedPermissions).toEqual({
        bridge: "selected:allow_once",
        native: "cancelled",
        spoofed: "cancelled",
      });
      expect(agentReport.mcpTools).toEqual(["codemode", "bridge_poll_result"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks a bridged Vibe tool call at Pi's beforeToolCall gate and returns denial text", async () => {
    const dir = scratch("infinitary-vibe-gate-block-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_ACP_BIN: process.execPath,
      };
      const toolDefs = [
        {
          name: "codemode",
          description: "Run code",
          parameters: { type: "object", properties: { code: { type: "string" } } },
        },
      ];
      const pool = new VibeSessionPool({ vibeHome: home });
      const { provider } = createVibeRuntime({
        pool,
        env,
        args: [FAKE, "--behavior", "mcp-tool", "--report", report],
        getCwd: () => dir,
        getSettings: () => ({}),
      });
      const model = modelFromDiscovery({
        id: "fake-one",
        name: "Fake one",
        thinkingLevels: ["off", "low", "high"],
      });
      const system = {
        role: "system" as const,
        content: "Use the tools.",
        toolsAdded: toolDefs,
        timestamp: Date.now(),
      };
      const userMessage = user("run it");
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("provider has no streamSimple");
      const first = await lastDoneEvents(
        streamSimple(model, { messages: [system, userMessage] } as never, {}),
      );
      expect(first.stopReason).toBe("toolUse");
      const call = first.content.find((block) => block.type === "toolCall");
      expect(call?.name).toBe("codemode");
      const agent: {
        beforeToolCall?: (
          context: unknown,
          signal?: AbortSignal,
        ) => Promise<{ block?: boolean } | undefined>;
      } = {};
      gatePiCalls(
        { agent } as never,
        {
          cwd: dir,
          tools: [],
          approval: () => ({ mode: "ask" as const }),
        } as never,
      );
      const verdict = await agent.beforeToolCall?.(
        {
          toolCall: { id: call?.id, name: call?.name, arguments: call?.arguments },
          args: call?.arguments,
        },
        undefined,
      );
      expect(verdict?.block).toBe(true);
      const denialText = "Blocked: Pi's beforeToolCall gate refused this action.";
      const denied = {
        role: "toolResult" as const,
        toolCallId: call?.id ?? "",
        toolName: "codemode",
        content: [{ type: "text" as const, text: denialText }],
        isError: true,
        timestamp: Date.now(),
      };
      const second = await lastDoneEvents(
        streamSimple(model, { messages: [system, userMessage, first, denied] } as never, {}),
      );
      expect(second.stopReason).toBe("stop");
      expect(
        second.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join(""),
      ).toContain(denialText);
      await pool.reset();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("truncates an oversized bridge result at 64,000 characters with a disclosure", async () => {
    const dir = scratch("infinitary-vibe-truncate-");
    const home = join(dir, "vibe-home");
    const report = join(dir, "report.json");
    try {
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_ACP_BIN: process.execPath,
      };
      const toolDefs = [
        {
          name: "codemode",
          description: "Run code",
          parameters: { type: "object", properties: { code: { type: "string" } } },
        },
      ];
      const pool = new VibeSessionPool({ vibeHome: home });
      const { provider } = createVibeRuntime({
        pool,
        env,
        args: [FAKE, "--behavior", "mcp-tool", "--report", report],
        getCwd: () => dir,
        getSettings: () => ({}),
      });
      const model = modelFromDiscovery({
        id: "fake-one",
        name: "Fake one",
        thinkingLevels: ["off", "low", "high"],
      });
      const system = {
        role: "system" as const,
        content: "Use the tools.",
        toolsAdded: toolDefs,
        timestamp: Date.now(),
      };
      const userMessage = user("run it");
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("provider has no streamSimple");
      const first = await lastDoneEvents(
        streamSimple(model, { messages: [system, userMessage] } as never, {}),
      );
      expect(first.stopReason).toBe("toolUse");
      const call = first.content.find((block) => block.type === "toolCall");
      const huge = "x".repeat(70_000);
      const warns: string[] = [];
      const warned = vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
        warns.push(String(message));
      });
      const toolResult = {
        role: "toolResult" as const,
        toolCallId: call?.id ?? "",
        toolName: "codemode",
        content: [{ type: "text" as const, text: huge }],
        isError: false,
        timestamp: Date.now(),
      };
      const second = await lastDoneEvents(
        streamSimple(model, { messages: [system, userMessage, first, toolResult] } as never, {}),
      );
      expect(second.stopReason).toBe("stop");
      const text = second.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      // 70 000 characters sent, 64 000 kept.
      expect(text).toContain("[bridge result truncated: 6000 chars dropped]");
      expect(warns).toContain(
        "[pi-vibe-acp] Tool result for codemode is 70000 characters, over the 64000-character bridge limit; the result sent to Vibe was truncated to 64000 characters (Pi kept the full result).",
      );
      warned.mockRestore();
      await pool.reset();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("binds the bridge on loopback and rejects missing keys, wrong Host and any Origin", async () => {
    const bridge = await startPiMcpBridge({
      tools: [
        {
          name: "codemode",
          piName: "codemode",
          description: "Run code",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });
    const token = bridge.descriptor.headers.find((h) => h.name === BRIDGE_TOKEN_HEADER)?.value;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    });
    const post = (headers: Record<string, string | undefined>): Promise<number> =>
      new Promise((resolve, reject) => {
        const url = new URL(bridge.descriptor.url);
        const clean = Object.fromEntries(
          Object.entries(headers).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        );
        const req = httpRequest(
          {
            hostname: url.hostname,
            port: Number(url.port),
            path: url.pathname,
            method: "POST",
            headers: {
              ...clean,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    try {
      expect(bridge.descriptor.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      expect(bridge.toolNames).toEqual(["codemode", "bridge_poll_result"]);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(await post({ [BRIDGE_TOKEN_HEADER]: token })).toBe(200);
      expect(await post({})).toBe(401);
      expect(await post({ [BRIDGE_TOKEN_HEADER]: "wrong" })).toBe(401);
      expect(await post({ [BRIDGE_TOKEN_HEADER]: token, Host: "evil.example" })).toBe(403);
      expect(await post({ [BRIDGE_TOKEN_HEADER]: token, Origin: "http://evil.example" })).toBe(403);
      expect(await post({ [BRIDGE_TOKEN_HEADER]: token, Origin: "http://127.0.0.1" })).toBe(403);
    } finally {
      await bridge.close();
    }
  });

  it("writes the bridge-only profile with only bridged tools allowed and disables ambient features", async () => {
    const dir = scratch("infinitary-vibe-bridge-");
    const home = join(dir, "vibe");
    try {
      mkdirSync(home, { recursive: true });
      const env: NodeJS.ProcessEnv = {
        ...hostEnv(),
        VIBE_HOME: home,
        VIBE_AGENT_PATHS: JSON.stringify(["/existing"]),
      };
      await applyBridgeOnlyEnv(env);
      expect(env.VIBE_DEFAULT_AGENT).toBe("pi-bridge");
      const paths = JSON.parse(String(env.VIBE_AGENT_PATHS)) as string[];
      const profileDir = paths[1];
      expect(profileDir).toBeTruthy();
      if (!profileDir) throw new Error("bridge profile folder was not added");
      const profile = readFileSync(join(profileDir, "pi-bridge.toml"), "utf8");
      expect(profile).toContain("enabled_tools");
      expect(profile).toContain("pi_*");
      expect(profile).toContain("mcp_pi.*");
      const staged = buildStagedVibeEnv({
        baseEnv: env,
        stagedHome: home,
        mode: "provider",
      });
      expect(staged.VIBE_INCLUDE_PROJECT_CONTEXT).toBe("false");
      expect(staged.VIBE_ENABLE_SUBAGENTS).toBe("false");
      expect(staged.VIBE_ENABLE_BACKGROUND_PROCESSES).toBe("false");
      expect(staged.VIBE_ENABLE_CONNECTORS).toBe("false");
      expect(staged.VIBE_ENABLE_TELEMETRY).toBe("false");
      const probe = buildStagedVibeEnv({
        baseEnv: env,
        stagedHome: home,
        mode: "probe",
      });
      expect(probe.VIBE_ENABLE_MCP).toBe("false");
      expect(probe.VIBE_SESSION_LOGGING__ENABLED).toBe("false");
      expect(env.VIBE_HOME).toBe(home);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
