import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { TaskRecord } from "../storage/taskRecords";
import { CrewTranscripts } from "./crewTranscript";

type Line = Record<string, unknown>;

const SESSION = "5a1d2c3e-0f00-4bcd-8e11-2a6f0c9d7b10";
const T0 = Date.parse("2026-10-09T10:00:00.000Z");
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const WORKTREE = "/work/theme-toggle";

function jsonl(lines: Line[]): string {
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function task(id = "t1", model: string | null = null): TaskRecord {
  return { id, worktreeDir: WORKTREE, model } as TaskRecord;
}

function setup(contextWindowOf?: (ref: { provider: string; id: string }) => number | null) {
  const root = scratchDir("infinitary-crew-stats-");
  const dir = join(root, "t1", "sessions");
  mkdirSync(dir, { recursive: true });
  const transcripts = new CrewTranscripts({
    recordDirOf: (taskId) => join(root, taskId, "sessions"),
    ...(contextWindowOf ? { contextWindowOf } : {}),
  });
  return { dir, transcripts };
}

const session = (id: string): Line => ({
  type: "session",
  version: 3,
  id,
  timestamp: iso(0),
  cwd: WORKTREE,
});

const user = (seconds: number, text: string): Line => ({
  type: "message",
  id: `u${seconds}`,
  timestamp: iso(seconds),
  message: { role: "user", content: text },
});

const piAssistant = (
  seconds: number,
  message: {
    provider?: string;
    model?: string;
    output?: number;
    durationMs?: number;
    totalTokens?: number;
    input?: number;
    cacheRead?: number;
    cacheWrite?: number;
  },
): Line => ({
  type: "message",
  id: `a${seconds}`,
  timestamp: iso(seconds),
  message: {
    role: "assistant",
    ...(message.provider ? { provider: message.provider } : {}),
    ...(message.model ? { model: message.model } : {}),
    content: [{ type: "text", text: "Done." }],
    usage: {
      input: message.input ?? 12000,
      output: message.output ?? 0,
      cacheRead: message.cacheRead ?? 0,
      cacheWrite: message.cacheWrite ?? 0,
      totalTokens: message.totalTokens,
    },
    ...(message.durationMs !== undefined ? { durationMs: message.durationMs } : {}),
    stopReason: "stop",
  },
});

const claudeAssistant = (seconds: number, message: Line): Line => ({
  type: "assistant",
  sessionId: SESSION,
  uuid: `a${seconds}`,
  timestamp: iso(seconds),
  message: {
    id: `m${seconds}`,
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: "Done." }],
    ...message,
  },
});

describe("the crewmate session's last request stats", () => {
  it("reads the newest session's last completed request: speed, context carried and window", () => {
    const { dir, transcripts } = setup(({ provider, id }) =>
      provider === "omlx-u5s" && id === "DeepSeek-V4.1-Flash-1214-oQ4e-mtp" ? 262144 : null,
    );
    writeFileSync(
      join(dir, `${SESSION}.jsonl`),
      jsonl([
        session(SESSION),
        user(1, "Goal: add a Theme toggle to Settings."),
        piAssistant(2, {
          provider: "omlx-u5s",
          model: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
          input: 12000,
          output: 500,
          cacheRead: 130000,
          totalTokens: 142500,
          durationMs: 10000,
        }),
        user(3, "Keep the toggle reachable with Tab too"),
        piAssistant(4, {
          provider: "omlx-u5s",
          model: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
          input: 12000,
          output: 400,
          cacheRead: 134000,
          totalTokens: 146400,
          durationMs: 8000,
        }),
      ]),
    );
    expect(transcripts.stats(task())).toEqual({ tps: 50, ctx: 146400, window: 262144 });
  });

  it("reads the newest session file when the task has several", () => {
    const { dir, transcripts } = setup(() => 200000);
    const older = join(dir, "old.jsonl");
    const newer = join(dir, `${SESSION}.jsonl`);
    writeFileSync(
      older,
      jsonl([
        session("old"),
        user(1, "Goal: old"),
        piAssistant(2, {
          provider: "omlx-u5s",
          model: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
          output: 100,
          totalTokens: 5000,
          durationMs: 1000,
        }),
      ]),
    );
    writeFileSync(
      newer,
      jsonl([
        session(SESSION),
        user(1, "Goal: new"),
        piAssistant(2, {
          provider: "omlx-u5s",
          model: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
          output: 200,
          totalTokens: 9000,
          durationMs: 2000,
        }),
      ]),
    );
    const past = new Date(T0 - 60_000);
    utimesSync(older, past, past);
    expect(transcripts.stats(task())).toEqual({ tps: 100, ctx: 9000, window: 200000 });
  });

  it("reads a Claude session's context from its counters and leaves speed unknown without a request duration", () => {
    const windowOf = vi.fn(() => 1000000);
    const { dir, transcripts } = setup(windowOf);
    writeFileSync(
      join(dir, `${SESSION}.jsonl`),
      jsonl([
        {
          type: "user",
          sessionId: SESSION,
          uuid: "u1",
          timestamp: iso(1),
          message: { role: "user", content: "Goal: add a Theme toggle to Settings." },
        },
        claudeAssistant(2, {
          usage: {
            input_tokens: 2,
            cache_creation_input_tokens: 1000,
            cache_read_input_tokens: 120000,
            output_tokens: 300,
          },
        }),
      ]),
    );
    expect(transcripts.stats(task())).toEqual({ tps: null, ctx: 121302, window: 1000000 });
    expect(windowOf).toHaveBeenCalledWith({
      provider: "anthropic-claude",
      id: "claude-sonnet-5-5",
    });
  });

  it("returns empty stats until a request records usage, then moves as the session grows", () => {
    const windowOf = vi.fn(() => 200000);
    const { dir, transcripts } = setup(windowOf);
    const path = join(dir, `${SESSION}.jsonl`);
    writeFileSync(
      path,
      jsonl([session(SESSION), user(1, "Goal: add a Theme toggle to Settings.")]),
    );
    expect(transcripts.stats(task())).toEqual({ tps: null, ctx: null, window: null });
    expect(windowOf).not.toHaveBeenCalled();

    appendFileSync(
      path,
      jsonl([
        piAssistant(2, {
          provider: "omlx-u5s",
          model: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
          output: 0,
          totalTokens: 5000,
          durationMs: 1000,
        }),
      ]),
    );
    expect(transcripts.stats(task())).toEqual({ tps: null, ctx: 5000, window: 200000 });
    expect(transcripts.stats(task())).toEqual({ tps: null, ctx: 5000, window: 200000 });
    expect(windowOf).toHaveBeenCalledTimes(1);

    appendFileSync(
      path,
      jsonl([
        piAssistant(3, {
          provider: "omlx-u5s",
          model: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
          output: 200,
          totalTokens: 7000,
          durationMs: 2000,
        }),
      ]),
    );
    expect(transcripts.stats(task())).toEqual({ tps: 100, ctx: 7000, window: 200000 });
    expect(windowOf).toHaveBeenCalledTimes(2);
  });

  it("falls back to the task's routed model when the entry names none and omits an unknown window", () => {
    const windowOf = vi.fn(() => null);
    const { dir, transcripts } = setup(windowOf);
    writeFileSync(
      join(dir, `${SESSION}.jsonl`),
      jsonl([
        session(SESSION),
        user(1, "Goal: add a Theme toggle to Settings."),
        piAssistant(2, { output: 150, totalTokens: 3000, durationMs: 3000 }),
      ]),
    );
    expect(transcripts.stats(task("t1", "omlx-u5s/DeepSeek-V4.1-Flash-1214-oQ4e-mtp"))).toEqual({
      tps: 50,
      ctx: 3000,
      window: null,
    });
    expect(windowOf).toHaveBeenCalledWith({
      provider: "omlx-u5s",
      id: "DeepSeek-V4.1-Flash-1214-oQ4e-mtp",
    });
  });
});
