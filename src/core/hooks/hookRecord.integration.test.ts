import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HookRun } from "@shared/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgyScenario } from "../../../tests/helpers/agyStandIn";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type Reply,
  type StubApi,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { claudeSeatBox, seatBoxesFlushed } from "../../../tests/helpers/claudeSeatHarness";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { piStubRuntime } from "../../../tests/helpers/piStubRuntime";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createAntigravitySessionFactory } from "../antigravity/session";
import { resetStoreLeasesForTest } from "../claude/claudeStoreLease";
import { appPathsFor } from "../paths";
import { createPiSessionFactory } from "../pi/session";
import type { ModelSession, SessionSpec } from "../session/session";
import { shellWord } from "./hookCommand";

/**
 * docs/hooks.md, "The wire": a hook written for Claude Code works unchanged
 * on every model, and its input names the crewmate's conversation and its
 * record. A hook that reads that record after each call, such as a review
 * that counts a session's tool calls and starts at the tenth, needs the
 * record to hold the call it runs after. Each runtime here runs ten shell
 * calls, `echo 1` to `echo 10`, under a real after-call hook that keeps its
 * input and the record at `transcript_path` as it stood while the hook ran.
 */

vi.setConfig({ testTimeout: 25_000 });

const CALLS = 10;
const INSTRUCTION = "You are a crewmate whose captain turned a review hook on.";

/** The hook: Node reads Claude Code's input and keeps it beside the record it names, as read. */
const READER = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
let text = "";
for await (const chunk of process.stdin) text += chunk;
const input = JSON.parse(text);
const path = input.transcript_path;
const record = typeof path === "string" && existsSync(path) ? readFileSync(path, "utf8") : null;
writeFileSync(join(process.argv[2], process.pid + ".json"), JSON.stringify({ input, record }));
`;

type Seen = {
  input: { session_id?: string; transcript_path?: string; tool_input?: { command?: string } };
  record: string | null;
};

function reviewHook(): { hook: HookRun; seen: () => Seen[] } {
  const dir = scratchDir("infinitary-hook-record-");
  const script = join(dir, "reader.mjs");
  const seenDir = join(dir, "seen");
  mkdirSync(seenDir);
  writeFileSync(script, READER);
  return {
    hook: {
      id: "user-review",
      name: "Claude Code user settings: review",
      event: "PostToolUse",
      matcher: "Bash",
      timeout: 10,
      parts: [[process.execPath, script, seenDir].map((word) => shellWord(word)).join(" ")],
      files: [],
    },
    seen: () =>
      readdirSync(seenDir).map(
        (name) => JSON.parse(readFileSync(join(seenDir, name), "utf8")) as Seen,
      ),
  };
}

/** A record read while it grows can end in a half-written line, which holds no whole entry yet. */
function entry(line: string): { message?: { content?: unknown } } | undefined {
  try {
    return JSON.parse(line) as { message?: { content?: unknown } };
  } catch {
    return undefined;
  }
}

/** The id of each call a record holds: Claude Code's `tool_use` blocks, Pi's `toolCall` parts. */
function callIds(record: string | null): string[] {
  return (record ?? "").split("\n").flatMap((line) => {
    const content = entry(line)?.message?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block: { type?: string; id?: string }) =>
      block.type === "tool_use" || block.type === "toolCall" ? [String(block.id)] : [],
    );
  });
}

/**
 * What each hook run read, in the order of the calls it ran after: the
 * call's number from its command, the session and record its input named,
 * and whether that record held the call.
 */
function readings(seen: Seen[], callId: (call: number) => string) {
  return seen
    .map(({ input, record }) => {
      const call = Number(/^echo (\d+)$/.exec(input.tool_input?.command ?? "")?.[1]);
      return {
        call,
        session: input.session_id,
        record: input.transcript_path,
        holdsCall: callIds(record).includes(callId(call)),
      };
    })
    .sort((a, b) => a.call - b.call);
}

function everyCall(session: ModelSession) {
  return Array.from({ length: CALLS }, (_, at) => ({
    call: at + 1,
    session: session.sessionId,
    record: session.recordPath(),
    holdsCall: true,
  }));
}

/** The model's side: each answer is the next shell call until the tenth has its result. */
const tenShellCalls: Reply = (request, res) => {
  const results = (request.body.messages ?? [])
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((block: { type?: string }) => block.type === "tool_result").length;
  if (results >= CALLS) return answerText(request, res, "Reviewed.");
  const shell = request.body.tools?.find((tool) => /^bash$/i.test(tool.name))?.name ?? "Bash";
  beginAnthropicStream(res, 42, request.n);
  writeAnthropicToolUse(res, 0, {
    id: `toolu_${results + 1}`,
    name: shell,
    args: { command: `echo ${results + 1}` },
  });
  finishAnthropicStream(res, "tool_use", 7);
};

const apis: StubApi[] = [];
const open: ModelSession[] = [];
afterEach(async () => {
  for (const session of open.splice(0)) {
    session.dispose();
    await session.closed();
  }
  await seatBoxesFlushed();
  resetStoreLeasesForTest();
  await Promise.all(apis.splice(0).map((api) => api.close()));
});

async function stubApi(isApp?: Parameters<typeof startStubApi>[0]): Promise<StubApi> {
  const api = await startStubApi(isApp);
  apis.push(api);
  api.answer(tenShellCalls);
  return api;
}

function hooksOf(hook: HookRun): NonNullable<SessionSpec["hooks"]> {
  return { runs: () => [hook], context: { copies: undefined, owner: "task-1" } };
}

describe("an after-call hook's record holds the call it runs after", () => {
  it("on Claude, the app's copy of the client's transcript", async () => {
    const api = await stubApi((body) =>
      (body.system ?? []).some((block) => block.text?.includes(INSTRUCTION)),
    );
    const box = claudeSeatBox(api);
    const review = reviewHook();
    const recordDir = appPathsFor(box.home).firstmateClaudeDir;
    const session = await box.sessions.open({
      ...codingSpec({
        binding: { backend: "claude", accountId: "acct_claude" },
        cwd: box.cwd,
        model: { provider: "anthropic-claude", id: "claude-opus-5-5" },
        instructions: INSTRUCTION,
        recordDir,
      }),
      approval: () => ({ mode: "full" }),
      hooks: hooksOf(review.hook),
    });
    await session.prompt("Run the ten checks.");
    expect(dirname(String(session.recordPath()))).toBe(recordDir);
    expect(readings(review.seen(), (call) => `toolu_${call}`)).toEqual(everyCall(session));
  });

  it("on Pi, the session's own file", async () => {
    const api = await stubApi();
    const runtime = await piStubRuntime(api.url, { provider: "stub-crew", id: "sol" });
    const root = scratchDir("infinitary-hook-record-pi-");
    const cwd = join(root, "project");
    mkdirSync(cwd);
    const recordDir = join(root, "record");
    const review = reviewHook();
    const session = await createPiSessionFactory({ agentDir: join(root, "pi") }).open({
      ...codingSpec({
        binding: { backend: "pi", runtime },
        cwd,
        model: { provider: "stub-crew", id: "sol" },
        instructions: INSTRUCTION,
        recordDir,
      }),
      hooks: hooksOf(review.hook),
    });
    open.push(session);
    await session.prompt("Run the ten checks.");
    expect(dirname(String(session.recordPath()))).toBe(recordDir);
    expect(readings(review.seen(), (call) => `toolu_${call}`)).toEqual(everyCall(session));
  });

  it("on Antigravity, the record the app writes from the program's updates", async () => {
    const home = scratchDir("infinitary-hook-record-agy-");
    const cwd = join(home, "project");
    mkdirSync(cwd);
    mkdirSync(join(home, "person"));
    const recordDir = join(home, "record");
    const scenario: AgyScenario = {
      version: "1.5.26",
      models: [{ id: "gemini-3-pro", name: "Gemini 3 Pro" }],
      currentModel: "gemini-3-pro",
      turns: [
        [
          ...Array.from({ length: CALLS }, (_, at) => ({
            shell: { command: `echo ${at + 1}`, output: `${at + 1}` },
          })),
          { say: "Reviewed." },
        ],
      ],
    };
    const scenarioPath = join(home, "scenario.json");
    writeFileSync(scenarioPath, JSON.stringify(scenario));
    const standIn = join(import.meta.dirname, "../../../tests/helpers/agyStandIn.ts");
    const review = reviewHook();
    const session = await createAntigravitySessionFactory({
      clientVersion: "9.9.9-test",
      cancelGraceMs: 2_000,
      home: join(home, "person"),
      launch: () => ({
        command: process.execPath,
        args: [standIn, scenarioPath, join(home, "agy-log.jsonl")],
      }),
    }).open({
      ...codingSpec({
        binding: { backend: "antigravity", accountId: "antigravity" },
        cwd,
        instructions: INSTRUCTION,
        tools: [],
        recordDir,
      }),
      hooks: hooksOf(review.hook),
    });
    open.push(session);
    await session.prompt("Run the ten checks.");
    // The app runs Antigravity's after-call hooks once the program reports
    // each call done, beside the turn, so the last ones can end after it.
    await vi.waitFor(() => expect(review.seen()).toHaveLength(CALLS), { timeout: 10_000 });
    expect(existsSync(String(session.recordPath()))).toBe(true);
    expect(dirname(String(session.recordPath()))).toBe(recordDir);
    expect(readings(review.seen(), (call) => `call-1-${call - 1}`)).toEqual(everyCall(session));
  });
});
