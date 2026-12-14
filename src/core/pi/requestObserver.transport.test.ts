import { Worker } from "node:worker_threads";
import type { Context, Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { afterEach, expect, it } from "vitest";
import { observeRequests } from "./requestObserver";
import type { ModelRuntime } from "./types";

/**
 * The ask: a Codex crewmate on a busy computer can shorten its conversation.
 * A summary is thousands of small events; over a WebSocket a busy event loop
 * reads them more slowly than they arrive, answers the provider's keep-alive
 * check late and loses the whole summary.
 */
let provider: Worker | undefined;
let held = false;
afterEach(async () => {
  held = false;
  await provider?.terminate();
});

/** Hold the event loop for `ms` of each of its turns, as a busy app's main thread is. */
function holdEventLoop(ms: number): void {
  held = true;
  const turn = () => {
    const until = performance.now() + ms;
    while (performance.now() < until);
    if (held) setImmediate(turn);
  };
  setImmediate(turn);
}

/** A made-up key naming a made-up account: the driver reads the account from it. */
const KEY = `x.${btoa(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-standin" } }))}.x`;

it("reads a Codex summary whole while its event loop is held", { timeout: 60_000 }, async () => {
  const events = 150;
  provider = new Worker(new URL("./fixtures/codexKeepAliveStandIn.mjs", import.meta.url), {
    workerData: { events, perSecond: 150, pingMs: 300, pongMs: 1_500 },
  });
  const port = await new Promise<number>((resolve) => provider?.once("message", resolve));
  const model: Model<"openai-codex-responses"> = {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: `http://127.0.0.1:${port}`,
    reasoning: false,
    input: ["text"],
    contextWindow: 272_000,
    maxTokens: 16_000,
    cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1 },
  };
  // The reply alone could also come from the driver's own fallback after a
  // WebSocket that failed before streaming, so what is asked of it is read too.
  const transports: unknown[] = [];
  const asked: typeof streamSimple = (target, prompt, options) => {
    transports.push(options?.transport);
    return streamSimple(target, prompt, options);
  };
  const runtime = observeRequests({ streamSimple: asked } as unknown as ModelRuntime).runtime;
  const context: Context = {
    messages: [{ role: "user", content: "Summarize this conversation.", timestamp: 0 }],
  };

  holdEventLoop(15);
  // Pi's summary calls are the ones that ask for no cache retention.
  const reply = await runtime
    .streamSimple(model, context, { apiKey: KEY, cacheRetention: "none" })
    .result();

  expect(transports).toEqual(["sse"]);
  expect(reply.errorMessage).toBeUndefined();
  expect(reply.content).toMatchObject([
    { type: "text", text: Array.from({ length: events }, (_, index) => ` w${index}`).join("") },
  ]);
});
