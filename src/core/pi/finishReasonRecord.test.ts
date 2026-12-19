import {
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  type Model,
  normalizeContext,
} from "@earendil-works/pi-ai";
import { streamSimple as streamCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { describe, expect, it, vi } from "vitest";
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

  async function reply(chunks: object[], served = model): Promise<AssistantMessage> {
    const observed = observeRequests(server(chunks));
    return observed.runtime.streamSimple(served, context, {}).result();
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

  it("keeps no words outside the stream's structure: reply text, thinking, tool input or echoed headers", async () => {
    const message = await reply([
      chunk({
        choices: [
          {
            index: 0,
            finish_reason: null,
            delta: {
              content: "The crew is waiting on review.",
              reasoning_details: [
                { type: "reasoning.summary", summary: "Weighing the merge order." },
              ],
              thinking_blocks: [{ type: "thinking", thinking: "Check the batch first." }],
            },
          },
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
                {
                  index: 1,
                  id: "call_2",
                  type: "custom",
                  custom: { name: "apply_patch", input: "*** Begin Patch" },
                },
              ],
            },
          },
        ],
      }),
      chunk({ choices: [], metadata: { authorization: "Bearer stand-in-session-key" } }),
      chunk({ choices: [{ index: 0, finish_reason: "error", delta: {} }] }),
    ]);
    const record = JSON.stringify(kept(message));
    for (const words of [
      "The crew is waiting on review.",
      "Weighing the merge order.",
      "Check the batch first.",
      "Merge the fix",
      "*** Begin Patch",
      "stand-in-session-key",
    ])
      expect(record).not.toContain(words);
    expect(record).toContain('"name":"emit_card"');
    expect(record).toContain('"name":"apply_patch"');
  });

  it("keeps the chunk that ended the reply when usage-only chunks follow it", async () => {
    const usageOnly = chunk({
      choices: [],
      usage: { prompt_tokens: 61_204, completion_tokens: 154, total_tokens: 61_358 },
    });
    const ended = chunk({
      choices: [{ index: 0, finish_reason: "error", delta: { content: "Done for now." } }],
      provider: "Google",
    });
    // A proxy's empty finish reason, and another choice's, do not end the reply Pi reads.
    const emptyReason = chunk({ choices: [{ index: 0, finish_reason: "", delta: {} }] });
    const otherChoice = chunk({
      choices: [
        { index: 0, finish_reason: null, delta: {} },
        { index: 1, finish_reason: "stop", delta: {} },
      ],
    });
    const message = await reply([
      ...thinkingThenError.slice(0, 2),
      ended,
      emptyReason,
      otherChoice,
      usageOnly,
      usageOnly,
    ]);
    const details = kept(message)[0]?.details;
    expect(message.errorMessage).toBe("Provider finish_reason: error");
    expect(details?.finishChunk).toEqual(
      chunk({
        choices: [{ index: 0, finish_reason: "error", delta: { content: "[13 chars]" } }],
        provider: "Google",
      }),
    );
    expect(details?.lastChunks).toEqual([emptyReason, otherChoice, usageOnly, usageOnly]);
  });

  it("keeps a failure the provider names, cut to 500 characters with any key hidden", async () => {
    const named = `The upstream request carried ghp_${"a".repeat(36)} and failed. ${"x".repeat(600)}`;
    const message = await reply([
      chunk({
        choices: [{ index: 0, finish_reason: "error", delta: {}, error: { message: named } }],
      }),
    ]);
    const shown = (
      kept(message)[0]?.details?.lastChunks as
        | Array<{
            choices: Array<{ error: { message: string } }>;
          }>
        | undefined
    )?.[0]?.choices[0]?.error.message;
    expect(shown?.startsWith("The upstream request carried [redacted token] and failed. xxx")).toBe(
      true,
    );
    expect(shown).toContain("… [658 chars]");
  });

  it("hides a credential in a kept failure text or a field name", async () => {
    const message = await reply([
      chunk({
        choices: [
          {
            index: 0,
            finish_reason: "error",
            delta: {},
            error: {
              message: "Upstream refused Authorization: Bearer stand-in-session-key-1234",
              [`ghp_${"b".repeat(36)}`]: "echoed",
            },
          },
        ],
      }),
    ]);
    expect(
      (
        kept(message)[0]?.details?.lastChunks as
          | Array<{ choices: Array<{ error?: unknown }> }>
          | undefined
      )?.[0]?.choices[0]?.error,
    ).toEqual({
      message: "Upstream refused [redacted credential]",
      "[redacted token]": "[redacted credential]",
    });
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
    const dropped = await reply([
      chunk({ choices: [{ index: 0, finish_reason: "network_error", delta: {} }] }),
    ]);
    expect(dropped.errorMessage).toBe("Provider finish_reason: network_error");
    expect(dropped.diagnostics).toBeUndefined();
    const safety = await reply(
      [
        chunk({
          choices: [
            {
              index: 0,
              finish_reason: "content_filter",
              native_finish_reason: "SAFETY",
              delta: {},
            },
          ],
        }),
      ],
      { ...model, provider: "openrouter" },
    );
    expect(safety.rawStopReason).toBe("content_filter.SAFETY");
    expect(safety.diagnostics).toBeUndefined();
    const nested = await reply(
      [
        chunk({
          choices: [
            {
              index: 0,
              finish_reason: "content_filter",
              native_finish_reason: "SAFETY (policy)",
              delta: {},
            },
          ],
        }),
      ],
      { ...model, provider: "openrouter" },
    );
    expect(nested.errorMessage).toBe(
      "Provider finish_reason: content_filter (native_finish_reason: SAFETY (policy))",
    );
    expect(nested.diagnostics).toBeUndefined();
  });

  it("keeps the raw ending of a reason that only starts like an explained one", async () => {
    const message = await reply([
      chunk({ choices: [{ index: 0, finish_reason: "network_error.v2", delta: {} }] }),
    ]);
    expect(kept(message).map((entry) => entry.details?.finishReason)).toEqual(["network_error.v2"]);
  });

  /** A runtime that hands one raw event on, then ends with the message an adapter built. */
  async function ended(
    sent: object,
    errorMessage: string,
  ): Promise<{
    message: AssistantMessage;
    requests: ReturnType<typeof observeRequests>["requests"];
  }> {
    // OpenRouter's image adapter fails a reply this way: no rawStopReason, no responseId.
    const failed = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: (await reply(thinkingThenError)).usage,
      stopReason: "error",
      errorMessage,
      timestamp: Date.now(),
    } as AssistantMessage;
    const observed = observeRequests({
      streamSimple: (_served, _sent, options) => {
        const stream = createAssistantMessageEventStream();
        void Promise.resolve(options?.onProviderStreamEvent?.(sent, model)).then(() =>
          stream.end(failed),
        );
        return stream;
      },
    } as ModelRuntime);
    const message = await observed.runtime.streamSimple(model, context, {}).result();
    return { message, requests: observed.requests };
  }

  it("reads the reason from the failure text when the adapter names no raw reason or response id", async () => {
    const sent = {
      choices: [{ index: 0, finish_reason: "error", native_finish_reason: "UNKNOWN" }],
    };
    const { message } = await ended(
      sent,
      "Provider finish_reason: error (native_finish_reason: UNKNOWN)",
    );
    expect(kept(message).map((entry) => entry.details)).toEqual([
      { finishReason: "error", chunks: 1, lastChunks: [sent] },
    ]);
  });

  it("adds nothing to an explained reason read from the failure text", async () => {
    const { message } = await ended(
      { choices: [{ index: 0, finish_reason: "content_filter", native_finish_reason: "SAFETY" }] },
      "Provider finish_reason: content_filter (native_finish_reason: SAFETY)",
    );
    expect(message.diagnostics).toBeUndefined();
  });

  // Google's usage reader reads `usageMetadata`, never `choices`, so the trail alone reads the throwing field.
  it("hands on a raw event whose fields throw when read, and the reply still ends", async () => {
    const vertex = { ...model, api: "google-vertex" } as unknown as typeof model;
    let reads = 0;
    const throwing = Object.defineProperty({}, "choices", {
      enumerable: true,
      get() {
        reads++;
        throw new Error("stand-in SDK getter");
      },
    });
    const handedOn: unknown[] = [];
    const observed = observeRequests({
      streamSimple: (_served, _sent, options) => {
        const stream = createAssistantMessageEventStream();
        void Promise.resolve(options?.onProviderStreamEvent?.(throwing, model)).then(async () => {
          stream.end(
            await reply([chunk({ choices: [{ index: 0, finish_reason: "stop", delta: {} }] })]),
          );
        });
        return stream;
      },
    } as ModelRuntime);
    const message = await observed.runtime
      .streamSimple(vertex, context, {
        onProviderStreamEvent: (event) => void handedOn.push(event),
      })
      .result();
    expect(reads).toBeGreaterThan(0);
    expect(handedOn).toEqual([throwing]);
    expect(message.stopReason).toBe("stop");
  });

  it("still gives the request its ledger record when a raw event cannot be copied", async () => {
    // The risk analysis's attack case: an adapter that hands on an SDK object, not parsed JSON.
    const looped: { self?: unknown } = {};
    looped.self = looped;
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { message, requests } = await ended(looped, "Provider finish_reason: error");
      await Promise.resolve();
      expect(kept(message)).toEqual([]);
      expect((requests[0]?.message as { stopReason?: unknown } | undefined)?.stopReason).toBe(
        "error",
      );
      // The copy's error is left out of the log: it may carry the words the copy keeps out.
      expect(warned.mock.calls).toEqual([
        ["[finish-reason] could not copy the stream's last chunks"],
      ]);
    } finally {
      warned.mockRestore();
    }
  });

  it("hides every value under a credential-named field, structure words included", async () => {
    const message = await reply([
      chunk({
        choices: [{ index: 0, finish_reason: "error", delta: {} }],
        session: { id: "opaque-session-9f8e" },
      }),
    ]);
    expect(
      (kept(message)[0]?.details?.lastChunks as Array<{ session?: unknown }> | undefined)?.[0]
        ?.session,
    ).toBe("[redacted credential]");
  });
});
