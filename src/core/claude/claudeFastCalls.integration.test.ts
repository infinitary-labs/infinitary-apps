import { mkdirSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  type StubRequest,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { SessionEvent } from "../session/session";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { createClaudeSessionFactory } from "./session";

/**
 * The order of a command's events on the real client, hermetically (the
 * boxed client of `tests/e2e/mockClaudeClient.ts` against a local stub API:
 * no sign-in, nothing billed). The quiet note names a call as open from its
 * `tool_start` until its `tool_end`, so a start heard again after its end,
 * or a result heard before its start (which the normalizer drops), would
 * leave a returned call listed. Measured on the pinned client with commands
 * that return at once, one and three in a single model response: it sends
 * each call once, before its result, and every result arrives, in any order
 * among parallel calls. A call open in the note is therefore one whose
 * result the host has not heard.
 */
const seen: Array<{ type: string; ids: string[] }> = [];

vi.mock("./claudeEvents", async (importOriginal) => {
  const original = await importOriginal<typeof import("./claudeEvents")>();
  return {
    ...original,
    fmEventsFromClaudeMessage: (...args: Parameters<typeof original.fmEventsFromClaudeMessage>) => {
      const message = args[0] as { type?: string; message?: { content?: unknown } };
      const content = Array.isArray(message.message?.content) ? message.message.content : [];
      seen.push({
        type: String(message.type),
        ids: content.flatMap((block: { type?: string; id?: string; tool_use_id?: string }) =>
          block.type === "tool_use"
            ? [`use:${block.id}`]
            : block.type === "tool_result"
              ? [`result:${block.tool_use_id}`]
              : [],
        ),
      });
      return original.fmEventsFromClaudeMessage(...args);
    },
  };
});

vi.setConfig({ testTimeout: 15_000 });

const MODEL = "claude-haiku-4-5";
const INSTRUCTION = "You are a crewmate running quick commands for the event-order measurement.";

let api: StubApi;
beforeAll(async () => {
  api = await startStubApi((body) => JSON.stringify(body.system ?? "").includes(INSTRUCTION));
});
afterAll(async () => {
  resetStoreLeasesForTest();
  await api.close();
});

function callsThenAnswers(count: number): void {
  const first = api.requests.length;
  api.answer((request: StubRequest, res: ServerResponse) => {
    if (request.n - first - 1 === 0) {
      beginAnthropicStream(res, 42, request.n);
      for (let at = 0; at < count; at++)
        writeAnthropicToolUse(res, at, {
          id: `toolu_${request.n}_${at}`,
          name: "Bash",
          args: { command: "true", description: "Return at once" },
        });
      finishAnthropicStream(res, "tool_use", 7);
      return;
    }
    answerText(request, res, "Done.");
  });
}

describe("the order of a fast tool call's events on the real client", () => {
  it.each([1, 3])("reports %s instant commands", async (count) => {
    const home = scratchDir("infinitary-claude-order-home-");
    const stub = writeMockClaudeClient(home, {
      turns: { baseUrl: api.url, credential: "subscription", maxRetries: 0 },
    });
    const cwd = join(home, "worktree");
    mkdirSync(cwd, { recursive: true });
    const env = { PATH: process.env.PATH ?? "", HOME: home, INFINITARY_CLAUDE_CLI: stub };
    const factory = createClaudeSessionFactory({
      configDir: join(home, ".claude"),
      env: () => env,
      clock: { now: () => Date.now(), register: () => () => {} },
      log: () => {},
    });
    const spec = codingSpec({
      binding: { backend: "claude", accountId: "acct_claude" },
      cwd,
      instructions: INSTRUCTION,
      model: { provider: CLAUDE_MODEL_PROVIDER, id: MODEL },
    });
    callsThenAnswers(count);
    seen.length = 0;
    const session = await factory.open(spec);
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.prompt("Run the quick commands.");
    } finally {
      session.dispose();
      await session.closed();
    }
    const raw = seen.flatMap((message) => message.ids);
    const tools = events.flatMap((event) =>
      event.type === "tool_start" || event.type === "tool_end"
        ? [`${event.type}:${event.callId}`]
        : [],
    );
    const uses = raw.filter((id) => id.startsWith("use:"));
    const results = raw.filter((id) => id.startsWith("result:"));
    expect(uses).toHaveLength(count);
    expect(new Set(uses).size).toBe(count);
    expect(results.map((id) => id.slice("result:".length)).sort()).toEqual(
      uses.map((id) => id.slice("use:".length)).sort(),
    );
    expect(raw.indexOf(results[0] ?? "")).toBeGreaterThan(raw.indexOf(uses.at(-1) ?? ""));
    expect(tools.filter((entry) => entry.startsWith("tool_start:"))).toHaveLength(count);
    expect(tools.filter((entry) => entry.startsWith("tool_end:"))).toHaveLength(count);
  });
});
