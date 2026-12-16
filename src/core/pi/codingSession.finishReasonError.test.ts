/**
 * The captain's ask: GitHub Copilot's gemini-4-neon kept ending first-mate
 * replies with `finish_reason: "error"`. Pi already retries that request,
 * and a turn failed only when every try ended the same way, with no cause in
 * "Provider finish_reason: error". They chose to find the cause first: each
 * failed try keeps the raw ending of its stream in the session file, where
 * the failures are read, while Pi's retry still answers the turn. A real Pi
 * session, as a crewmate opens it, on a loopback stand-in for Copilot's
 * OpenAI-compatible service.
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
  await new Promise((resolve) => service?.close(resolve));
  opened = undefined;
  service = undefined;
});

/** Copilot's envelope on every chunk of one completion. */
const chunk = (id: string, fields: object) =>
  `data: ${JSON.stringify({ id, created: 1_797_428_000, model: MODEL, ...fields })}\n\n`;

/** The first request ends as the failed tries in the first mate's session did; the retry answers. */
async function copilotStandIn(): Promise<{ url: string; requests: () => number }> {
  const port = await claimedPort();
  let requests = 0;
  service = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      requests++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const id = `chatcmpl-copilot-${requests}`;
      const usage = { prompt_tokens: 1_204, completion_tokens: 154, total_tokens: 1_358 };
      res.end(
        requests === 1
          ? chunk(id, {
              choices: [
                {
                  index: 0,
                  finish_reason: null,
                  delta: { role: "assistant", reasoning_text: THINKING },
                },
              ],
            }) +
              chunk(id, { choices: [{ index: 0, finish_reason: "error", delta: {} }], usage }) +
              "data: [DONE]\n\n"
          : chunk(id, {
              choices: [
                { index: 0, finish_reason: null, delta: { role: "assistant", content: ANSWER } },
              ],
            }) +
              chunk(id, { choices: [{ index: 0, finish_reason: "stop", delta: {} }], usage }) +
              "data: [DONE]\n\n",
      );
    });
  });
  const listening = service;
  return new Promise((resolve) =>
    listening.listen(port, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests: () => requests,
      }),
    ),
  );
}

interface SavedEntry {
  type: string;
  message?: {
    role?: string;
    stopReason?: string;
    errorMessage?: string;
    content?: Array<{ type: string; text?: string }>;
    diagnostics?: Array<{
      type: string;
      details?: { finishReason?: string; lastChunks?: unknown[] };
    }>;
  };
}

it("saves the failed try's raw ending in the session file, and Pi's retry still answers the turn", async () => {
  const standIn = await copilotStandIn();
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

  await session.prompt("Point the task at the inspection evidence.");

  const resume = session.resume();
  if (resume?.backend !== "pi") throw new Error("The Pi session named no session file.");
  const saved = readFileSync(resume.sessionFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SavedEntry);
  const replies = saved.filter((entry) => entry.message?.role === "assistant");
  const failed = replies.find((entry) => entry.message?.stopReason === "error")?.message;
  const record = failed?.diagnostics?.find((entry) => entry.type === FINISH_REASON_DIAGNOSTIC);

  expect(standIn.requests()).toBe(2);
  expect(failed?.errorMessage).toBe("Provider finish_reason: error");
  expect(record?.details?.finishReason).toBe("error");
  expect(record?.details?.lastChunks).toHaveLength(2);
  expect(JSON.stringify(record)).not.toContain(JSON.stringify(THINKING).slice(1, -1));
  expect(replies.at(-1)?.message?.stopReason).toBe("stop");
  expect(replies.at(-1)?.message?.content).toContainEqual(
    expect.objectContaining({ type: "text", text: ANSWER }),
  );
});
