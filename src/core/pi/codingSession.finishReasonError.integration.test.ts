/**
 * The captain's ask: GitHub Copilot's gemini-4-neon kept ending first-mate
 * replies with `finish_reason: "error"`. Pi already retries that request,
 * and a turn failed only when every try ended the same way, with no cause in
 * "Provider finish_reason: error". They chose to find the cause first: each
 * failed try keeps the raw ending of its stream in the session file, where
 * the failures are read, while Pi's retry still answers the turn. A real Pi
 * session, as a crewmate opens it, on a loopback stand-in for Copilot's
 * OpenAI-compatible service. An integration test: Pi's retry waits its own
 * backoff on the real clock, 2 s before the second try and 4 s before the third.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ModelSession } from "../session/session";
import { FINISH_REASON_DIAGNOSTIC } from "./finishReasonRecord";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

const PROVIDER = "copilot-standin";
const MODEL = "gemini-4-neon";
const THINKING = "**Refining Code Inspection**\n\nI'm currently pointing the task at the evidence";
const ANSWER = "Pointed the task at the inspection evidence.";

let service: Server | undefined;
let opened: ModelSession | undefined;
afterEach(async () => {
  opened?.dispose();
  await opened?.closed();
  await catalogRefreshesSettled();
  service?.closeAllConnections();
  const running = service;
  if (running) await new Promise((resolve) => running.close(resolve));
  opened = undefined;
  service = undefined;
});

/** Copilot's envelope on every chunk of one completion. */
const chunk = (id: string, fields: object) =>
  `data: ${JSON.stringify({ id, created: 1_797_428_000, model: MODEL, ...fields })}\n\n`;
const usage = { prompt_tokens: 1_204, completion_tokens: 154, total_tokens: 1_358 };

/** How the failed tries in the first mate's session ended: thinking only, then `error`. */
const thinkingThenError = (id: string) =>
  chunk(id, {
    choices: [
      { index: 0, finish_reason: null, delta: { role: "assistant", reasoning_text: THINKING } },
    ],
  }) +
  chunk(id, { choices: [{ index: 0, finish_reason: "error", delta: {} }], usage }) +
  "data: [DONE]\n\n";

const answers = (id: string) =>
  chunk(id, {
    choices: [{ index: 0, finish_reason: null, delta: { role: "assistant", content: ANSWER } }],
  }) +
  chunk(id, { choices: [{ index: 0, finish_reason: "stop", delta: {} }], usage }) +
  "data: [DONE]\n\n";

interface StandIn {
  url: string;
  /** Each request's body as Pi sent it. */
  bodies: unknown[];
}

/** Answers the n-th request with the n-th script, the last one for every later request. */
async function copilotStandIn(script: Array<(id: string) => string>): Promise<StandIn> {
  const port = await claimedPort();
  const bodies: StandIn["bodies"] = [];
  service = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part: string) => {
      body += part;
    });
    req.on("end", () => {
      bodies.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const answer = script[Math.min(bodies.length, script.length) - 1] ?? answers;
      res.end(answer(`chatcmpl-copilot-${bodies.length}`));
    });
  });
  // Node's 5 s idle close would race Pi's 4 s backoff before the third try; afterEach closes every socket.
  service.keepAliveTimeout = 0;
  const listening = service;
  return new Promise((resolve) =>
    listening.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${port}`, bodies })),
  );
}

async function openSession(standIn: StandIn): Promise<ModelSession> {
  const root = scratchDir("infinitary-pi-finish-reason-");
  const store = join(root, "store");
  mkdirSync(store, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(store, "models.json"),
    JSON.stringify({
      providers: {
        [PROVIDER]: {
          name: "Copilot stand-in",
          baseUrl: standIn.url,
          api: "openai-completions",
          apiKey: "stand-in-key",
          models: [
            {
              id: MODEL,
              name: MODEL,
              input: ["text"],
              reasoning: true,
              contextWindow: 1_048_576,
              maxTokens: 65_536,
              cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
            },
          ],
        },
      },
    }),
  );
  const runtime = await createModelRuntime({
    authPath: join(store, "auth.json"),
    modelsPath: join(store, "models.json"),
    catalogBaseUrl: standIn.url,
  });
  const session = await createPiSessionFactory({ agentDir: join(root, "pi") }).open(
    codingSpec({
      binding: { backend: "pi", runtime },
      cwd: root,
      model: { provider: PROVIDER, id: MODEL },
      recordDir: join(root, "sessions"),
    }),
  );
  opened = session;
  return session;
}

function savedReplies(session: ModelSession): SavedEntry[] {
  const resume = session.resume();
  if (resume?.backend !== "pi") throw new Error("The Pi session named no session file.");
  return readFileSync(resume.sessionFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SavedEntry)
    .filter((entry) => entry.message?.role === "assistant");
}

const recordOf = (entry: SavedEntry | undefined) =>
  entry?.message?.diagnostics?.find((diagnostic) => diagnostic.type === FINISH_REASON_DIAGNOSTIC);

interface SavedEntry {
  type: string;
  message?: {
    role?: string;
    stopReason?: string;
    errorMessage?: string;
    content?: Array<{ type: string; text?: string }>;
    diagnostics?: Array<{
      type: string;
      details?: { finishReason?: string; responseId?: string; lastChunks?: unknown[] };
    }>;
  };
}

it("saves the failed try's raw ending in the session file, and Pi's retry still answers the turn", async () => {
  const standIn = await copilotStandIn([thinkingThenError, answers]);
  const session = await openSession(standIn);

  await session.prompt("Point the task at the inspection evidence.");

  const replies = savedReplies(session);
  const failed = replies.find((entry) => entry.message?.stopReason === "error");
  const record = recordOf(failed);
  expect(standIn.bodies).toHaveLength(2);
  expect(failed?.message?.errorMessage).toBe("Provider finish_reason: error");
  expect(record?.details?.finishReason).toBe("error");
  expect(record?.details?.lastChunks).toHaveLength(2);
  expect(JSON.stringify(record)).not.toContain(JSON.stringify(THINKING).slice(1, -1));
  expect(replies.at(-1)?.message?.stopReason).toBe("stop");
  expect(replies.at(-1)?.message?.content).toContainEqual(
    expect.objectContaining({ type: "text", text: ANSWER }),
  );
}, 10_000);

it("saves a raw ending on every try when each one fails", async () => {
  const standIn = await copilotStandIn([thinkingThenError]);
  const session = await openSession(standIn);

  await session.prompt("Point the task at the inspection evidence.").catch(() => undefined);

  const failed = savedReplies(session).filter((entry) => entry.message?.stopReason === "error");
  // codingSpec bounds each request to 2 retries: 3 tries in all.
  expect(standIn.bodies).toHaveLength(3);
  expect(failed).toHaveLength(3);
  expect(failed.map((entry) => recordOf(entry)?.details?.responseId)).toEqual([
    "chatcmpl-copilot-1",
    "chatcmpl-copilot-2",
    "chatcmpl-copilot-3",
  ]);
  // Each try's own two chunks, thinking then the error, under its own completion id.
  expect(
    failed.map((entry) =>
      (recordOf(entry)?.details?.lastChunks as Array<{ id?: string }> | undefined)?.map(
        (kept) => kept.id,
      ),
    ),
  ).toEqual([1, 2, 3].map((n) => [`chatcmpl-copilot-${n}`, `chatcmpl-copilot-${n}`]));
}, 20_000);
