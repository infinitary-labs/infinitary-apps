import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { isAuthFailureMessage } from "../../shared/authFailure";
import { questionSessionSpec } from "../session/questionSession";
import type { SessionEvent } from "../session/session";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

/**
 * Command Code's Provider API refusals as a session reads them: a Go plan
 * has no Provider API access (403 upgrade_required), a spent allowance or
 * rolling window answers 429 usage_exceeded, and a missing session header
 * answers 400 session_id_required naming CommandCode-Session-Id. Each body
 * is Command Code's own published envelope.
 */
const STYLES = [
  { style: "anthropic-messages", model: "claude-haiku-5-5" },
  { style: "openai-completions", model: "minimax/minimax-m4" },
  { style: "openai-responses", model: "gpt-6-luna" },
] as const;

const REFUSALS = [
  {
    says: "the Go plan has no Provider API access",
    status: 403,
    code: "upgrade_required",
    type: "upgrade_required",
    message: "You're on the Go plan, which works only in Command Code: no Provider API.",
    cutOff: { class: "refused" },
  },
  {
    says: "the rolling window or credits are spent",
    status: 429,
    code: "usage_exceeded",
    type: "rate_limit_error",
    message: "You've reached your 5-hour usage limit. Resets in 2h 41m (3:00 PM).",
    cutOff: { class: "no_headroom" },
  },
  {
    says: "the session header is missing",
    status: 400,
    code: "session_id_required",
    type: "invalid_request_error",
    message:
      "Missing session ID. Send a CommandCode-Session-Id header with one stable value per conversation.",
    cutOff: "none",
  },
] as const;

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await catalogRefreshesSettled();
});

async function refusedTurn(model: string, status: number, body: unknown) {
  let requests = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.method !== "POST") {
        response.writeHead(503);
        response.end();
        return;
      }
      requests += 1;
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = scratchDir("infinitary-command-code-refusals-");
  mkdirSync(dir, { recursive: true });
  const authPath = join(dir, "auth.json");
  writeFileSync(
    authPath,
    JSON.stringify({ "command-code": { type: "api_key", key: "sk-studio" } }),
    { mode: 0o600 },
  );
  const modelsPath = join(dir, "models.json");
  writeFileSync(
    modelsPath,
    JSON.stringify({ providers: { "command-code": { baseUrl: `${base}/provider/v1` } } }),
  );
  const runtime = await createModelRuntime({ authPath, modelsPath, catalogBaseUrl: base });
  const api = runtime.getModel("command-code", model)?.api;
  const events: SessionEvent[] = [];
  const session = await createPiSessionFactory({ agentDir: join(dir, "agent") }).open(
    questionSessionSpec({
      homeDir: dir,
      binding: { backend: "pi", runtime },
      model: { provider: "command-code", id: model },
      instruction: "Answer with one word.",
    }),
  );
  session.subscribe((event) => events.push(event));
  try {
    await session.prompt("What kind?").catch(() => {});
  } finally {
    session.dispose();
  }
  return {
    api,
    requests,
    failures: events.flatMap((event) =>
      event.type === "turn_failed" ? [{ cutOff: event.cutOff ?? "none", error: event.error }] : [],
    ),
  };
}

describe.each(STYLES)("a Command Code refusal of a $style request", ({ style, model }) => {
  it.each(REFUSALS)("says $says, and is asked once", async (refusal) => {
    const turn = await refusedTurn(model, refusal.status, {
      error: { type: refusal.type, code: refusal.code, message: refusal.message },
    });
    expect(turn.api).toBe(style);
    expect(turn.requests).toBe(1);
    expect(turn.failures).toHaveLength(1);
    const failure = turn.failures[0];
    if (!failure) throw new Error("Missing the refusal failure");
    expect(failure.cutOff).toEqual(refusal.cutOff);
    if (refusal.code === "session_id_required")
      expect(failure.error).toContain("CommandCode-Session-Id");
  });

  it("answers 401 UNAUTHORIZED as a sign-in failure, not a plan refusal", async () => {
    const turn = await refusedTurn(model, 401, {
      success: false,
      error: { code: "UNAUTHORIZED", status: 401 },
    });
    expect(turn.api).toBe(style);
    expect(turn.failures).toHaveLength(1);
    const failure = turn.failures[0];
    if (!failure) throw new Error("Missing the sign-in failure");
    expect(failure.cutOff).toBe("none");
    expect(isAuthFailureMessage(failure.error)).toBe(true);
  });
});

it("leaves an ordinary 429 rate limit as an ordinary failure", async () => {
  const turn = await refusedTurn("minimax/minimax-m4", 429, {
    error: { type: "rate_limit_error", code: "rate_limit_error", message: "Rate limit exceeded" },
  });
  const failure = turn.failures[0];
  if (!failure) throw new Error("Missing the rate-limit failure");
  expect(failure.cutOff).toBe("none");
});
