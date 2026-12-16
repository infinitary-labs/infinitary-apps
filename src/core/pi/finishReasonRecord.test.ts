import {
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  type Model,
  normalizeContext,
} from "@earendil-works/pi-ai";
import { streamSimple as streamCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { describe, expect, it } from "vitest";
import { FINISH_REASON_DIAGNOSTIC } from "./finishReasonRecord";
import { observeRequests } from "./requestObserver";
import type { ModelRuntime } from "./types";

/**
 * The captain's ask: GitHub Copilot's gemini-4-neon kept ending first-mate
 * replies with `finish_reason: "error"`, which Pi reports as "Provider
 * finish_reason: error" and carries no cause. They chose to find the cause
 * first: when a reply ends that way, keep what the provider actually sent at
 * the end of its stream beside the failed message.
 */
describe("the raw ending kept for a reply that finished with an error", () => {
  const model: Model<"openai-completions"> = {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    api: "openai-completions",
    provider: "copilot-standin",
    baseUrl: "http://127.0.0.1:9",
    reasoning: true,
    input: ["text"],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
  };
  const context: Context = { messages: [{ role: "user", content: "go on", timestamp: 0 }] };
  const THINKING =
    "**Refining Code Inspection**\n\nI'm currently pointing the task at the evidence";

  /** Copilot's chunk envelope: one completion id, its creation time and the model on every chunk. */
  const chunk = (fields: object) => ({
    id: "chatcmpl-copilot-1",
    created: 1_797_428_000,
    model: model.id,
    ...fields,
  });
  /** The failed replies in the first mate's session: about 150 tokens of thinking, no text, no tool call. */
  const thinkingThenError = [
    chunk({
      choices: [{ index: 0, finish_reason: null, delta: { role: "assistant", content: null } }],
    }),
    chunk({
      choices: [
        { index: 0, finish_reason: null, delta: { content: null, reasoning_text: THINKING } },
      ],
    }),
    chunk({
      choices: [{ index: 0, finish_reason: "error", delta: { content: null } }],
      usage: { prompt_tokens: 61_204, completion_tokens: 154, total_tokens: 61_358 },
    }),
  ];

  function server(chunks: object[]): ModelRuntime {
    const body = chunks.map((sent) => `data: ${JSON.stringify(sent)}\n\n`).join("");
    const fetch = async () =>
      new Response(`${body}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    return {
      streamSimple: (served, sent, options) =>
        streamCompletions(served as Model<"openai-completions">, normalizeContext(sent), {
          ...options,
          apiKey: "scratch",
          fetch,
        }),
    } as ModelRuntime;
  }

  async function reply(chunks: object[]): Promise<AssistantMessage> {
    const observed = observeRequests(server(chunks));
    return observed.runtime.streamSimple(model, context, {}).result();
  }

  const kept = (message: AssistantMessage) =>
    message.diagnostics?.filter((entry) => entry.type === FINISH_REASON_DIAGNOSTIC) ?? [];

  it("keeps the stream's last chunks on the failed message, each reply text as its length", async () => {
    const message = await reply(thinkingThenError);
    expect(message.errorMessage).toBe("Provider finish_reason: error");
    expect(kept(message)).toHaveLength(1);
    expect(kept(message)[0]?.details).toEqual({
      finishReason: "error",
      responseId: "chatcmpl-copilot-1",
      chunks: 3,
      lastChunks: [
        chunk({
          choices: [{ index: 0, finish_reason: null, delta: { role: "assistant", content: null } }],
        }),
        chunk({
          choices: [
            {
              index: 0,
              finish_reason: null,
              delta: { content: null, reasoning_text: `[${THINKING.length} chars]` },
            },
          ],
        }),
        chunk({
          choices: [{ index: 0, finish_reason: "error", delta: { content: null } }],
          usage: { prompt_tokens: 61_204, completion_tokens: 154, total_tokens: 61_358 },
        }),
      ],
    });
  });

  it("keeps only the stream's last four chunks, counting them all", async () => {
    const words = ["One", "two", "three", "four", "five", "six"].map((word) =>
      chunk({ choices: [{ index: 0, finish_reason: null, delta: { reasoning_text: word } }] }),
    );
    const message = await reply([...words, thinkingThenError[2] as object]);
    const details = kept(message)[0]?.details;
    expect(details?.chunks).toBe(7);
    expect(details?.lastChunks).toEqual([
      chunk({
        choices: [{ index: 0, finish_reason: null, delta: { reasoning_text: "[4 chars]" } }],
      }),
      chunk({
        choices: [{ index: 0, finish_reason: null, delta: { reasoning_text: "[4 chars]" } }],
      }),
      chunk({
        choices: [{ index: 0, finish_reason: null, delta: { reasoning_text: "[3 chars]" } }],
      }),
      thinkingThenError[2],
    ]);
  });

  it("writes no reply text, tool call or tool arguments into the record", async () => {
    const message = await reply([
      chunk({
        choices: [
          { index: 0, finish_reason: null, delta: { content: "The crew is waiting on review." } },
        ],
      }),
      chunk({
        choices: [
          {
            index: 0,
            finish_reason: null,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "emit_card", arguments: '{"title":"Merge the fix"}' },
                },
              ],
            },
          },
        ],
      }),
      chunk({ choices: [{ index: 0, finish_reason: "error", delta: {} }] }),
    ]);
    const record = JSON.stringify(kept(message));
    expect(record).not.toContain("The crew is waiting on review.");
    expect(record).not.toContain("Merge the fix");
    expect(record).toContain('"name":"emit_card"');
  });

  it("adds nothing to a reply that ended normally or failed for another reason", async () => {
    const stopped = await reply([
      chunk({ choices: [{ index: 0, finish_reason: null, delta: { content: "Done." } }] }),
      chunk({ choices: [{ index: 0, finish_reason: "stop", delta: {} }] }),
    ]);
    const filtered = await reply([
      chunk({ choices: [{ index: 0, finish_reason: "content_filter", delta: {} }] }),
    ]);
    expect(stopped.stopReason).toBe("stop");
    expect(stopped.diagnostics).toBeUndefined();
    expect(filtered.errorMessage).toBe("Provider finish_reason: content_filter");
    expect(filtered.diagnostics).toBeUndefined();
  });

  it("still gives the request its ledger record when a raw event cannot be copied", async () => {
    // The risk analysis's attack case: an adapter that hands on an SDK object, not parsed JSON.
    const looped: { self?: unknown } = {};
    looped.self = looped;
    const failed = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: (await reply(thinkingThenError)).usage,
      stopReason: "error",
      errorMessage: "Provider finish_reason: error",
      timestamp: Date.now(),
    } as AssistantMessage;
    const observed = observeRequests({
      streamSimple: (_served, _sent, options) => {
        const stream = createAssistantMessageEventStream();
        void Promise.resolve(options?.onProviderStreamEvent?.(looped, model)).then(() =>
          stream.end(failed),
        );
        return stream;
      },
    } as ModelRuntime);
    const message = await observed.runtime.streamSimple(model, context, {}).result();
    await Promise.resolve();
    expect(kept(message)).toEqual([]);
    expect(
      (observed.requests[0]?.message as { stopReason?: unknown } | undefined)?.stopReason,
    ).toBe("error");
  });
});
