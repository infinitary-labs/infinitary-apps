import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { describe, expect, it } from "vitest";
import { chatFrame, customResponsesText } from "../../../tests/helpers/customApiDialect";
import { crewProblem, isProviderRefusal } from "../../shared/plainProblem";
import { customCapabilities, customCapabilityProfiles } from "./customApiModels";
import { CustomApiError } from "./customApiPolicy";
import type { CustomGeneration } from "./customApiProtocol";
import { customApiStream } from "./customApiStream";
import type { CustomApiTransport } from "./customApiTransport";
import { OpenRouterRefusedError } from "./openRouterRefusal";
import { fmEventsFromPiEvent } from "./piEvents";

/**
 * Outside issue #1393: a custom connection's server refused every turn with
 * a 400, and the task read "The server could not complete the request." on
 * each try, so the crew never counted it as a refusal and retried the same
 * history every fifteen minutes with no end (docs/inbox.md, "Stuck at its
 * provider").
 */

const model = {
  id: "claude-opus-5-5",
  api: "anthropic-messages",
  provider: "firstmate-custom-synthetic",
  maxTokens: 16_000,
} as Model<"anthropic-messages">;

// The reason a binding gateway gave, which the transport keeps on the error.
const REASON =
  "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.";

async function failedTurn(error: CustomApiError): Promise<AssistantMessage | undefined> {
  const stream = customApiStream(async () => {
    throw error;
  })(model, normalizeContext({ messages: [] }), {});
  for await (const event of stream) if (event.type === "error") return event.error;
  return undefined;
}

async function failedTurnWords(error: CustomApiError): Promise<string | undefined> {
  return (await failedTurn(error))?.errorMessage;
}

/** The `turn_failed` event the crew reads when Pi ends the turn on that message. */
async function turnFailed(error: CustomApiError) {
  const message = await failedTurn(error);
  return fmEventsFromPiEvent({ type: "turn_end", message }, "task-1", model.provider).find(
    (event) => event.type === "turn_failed",
  );
}

describe("the words a custom connection's failed turn records", () => {
  it("names a refused request's 4xx, so the crew counts it as a refusal, and leaves its reason out", async () => {
    const words = await failedTurnWords(
      new CustomApiError("server", 400, undefined, undefined, REASON),
    );
    expect(words).toBe("The server refused the request (400).");
    expect(isProviderRefusal(words)).toBe(true);
    expect(crewProblem(words)).toBe("the provider refused the crewmate's request");
  });

  it("carries a refused request's reason to the crew beside its words, never in them", async () => {
    expect(
      await turnFailed(new CustomApiError("server", 400, undefined, undefined, REASON)),
    ).toEqual({
      type: "turn_failed",
      taskId: "task-1",
      error: "The server refused the request (400).",
      serverReason: REASON,
    });
  });

  it("carries no reason for a failure the server gave none for", async () => {
    expect(await turnFailed(new CustomApiError("server", 503))).toEqual({
      type: "turn_failed",
      taskId: "task-1",
      error: "The server could not complete the request.",
    });
  });

  it("keeps a server failure, which waiting can pass, out of the refusals", async () => {
    const words = await failedTurnWords(new CustomApiError("server", 503));
    expect(words).toBe("The server could not complete the request.");
    expect(isProviderRefusal(words)).toBe(false);
  });
});

it("says a reply began while it still runs, and holds what it says until it is whole", async () => {
  let reply: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      reply = controller;
    },
  });
  const transport: CustomApiTransport = {
    async request() {
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
    assertSafeOutput() {},
    close() {},
  };
  const stream = customApiStream(async () => ({
    transport,
    release: () => {},
    generation: {
      protocol: "openai-completions",
      model: "r",
      limits: { context: 200_000, output: 4_096 },
      storage: { kind: "no-store" },
    },
  }))(
    { ...model, id: "r", api: "openai-completions" } as unknown as Model<"anthropic-messages">,
    normalizeContext({ messages: [{ role: "user", content: "Synthetic request.", timestamp: 0 }] }),
    {},
  );
  const events = stream[Symbol.asyncIterator]();
  const began = (await events.next()).value;
  const next = events.next();
  const write = (frames: string) => reply?.enqueue(new TextEncoder().encode(frames));
  write(chatFrame({ content: "Not yet" }));
  const held = await Promise.race([next, new Promise((ok) => setTimeout(ok, 50, "held"))]);
  expect(held).toBe("held");
  expect(began).toMatchObject({ type: "start", partial: { content: [] } });

  write(`${chatFrame({}, "stop")}data: [DONE]\n\n`);
  reply?.close();
  const rest = [(await next).value?.type];
  for (let event = await events.next(); !event.done; event = await events.next())
    rest.push(event.value.type);
  expect(rest).not.toContain("start");
  expect(rest.at(-1)).toBe("done");
});

/**
 * Pi asks for no cache on a summary (`guardSummaries` reads its none), so a
 * custom connection sends the summary with only the server's own caching,
 * whatever the line's Cache retention; a server that refuses that form gets
 * it once more at the line's own setting (docs/custom-api.md, "Cache").
 */
describe("a summary request on a custom connection", () => {
  const explicit = customCapabilityProfiles().find(
    ({ id, protocol }) =>
      protocol === "openai-responses" &&
      (customCapabilities(protocol, id).compat as { supportsExplicitPromptCacheMode?: boolean })
        .supportsExplicitPromptCacheMode === true,
  )?.id;
  const responses = {
    ...model,
    id: "r",
    api: "openai-responses",
  } as unknown as Model<"anthropic-messages">;
  const context = normalizeContext({
    systemPrompt: "Synthetic instructions.",
    messages: [{ role: "user", content: "Synthetic request.", timestamp: 0 }],
  });

  /** A server that answers each request in turn, or refuses it with a 400 where `refuse` says. */
  function server(refuse: (sent: number) => boolean) {
    const bodies: Record<string, unknown>[] = [];
    const transport: CustomApiTransport = {
      async request(_operation, body) {
        bodies.push(JSON.parse(body ?? "{}"));
        if (refuse(bodies.length)) throw new CustomApiError("server", 400);
        return new Response(customResponsesText("summary"), {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
      assertSafeOutput() {},
      close() {},
    };
    return { bodies, transport };
  }

  async function run(
    transport: CustomApiTransport,
    generation: Omit<CustomGeneration, "context">,
    on: Model<"anthropic-messages">,
    cacheRetention?: "none",
  ) {
    const refusals: CustomApiError[] = [];
    const stream = customApiStream(
      async () => ({ transport, release: () => {}, generation }),
      (error) => refusals.push(error),
    )(on, context, { sessionId: "session-1", ...(cacheRetention ? { cacheRetention } : {}) });
    return { message: await stream.result(), refusals };
  }

  const longLine: Omit<CustomGeneration, "context"> = {
    protocol: "openai-responses",
    model: "r",
    limits: { context: 400_000, output: 4_096 },
    storage: { kind: "no-store" },
    capabilities: customCapabilities("openai-responses", explicit ?? ""),
    cacheRetention: "long",
  };

  it("asks a Long line for no cache of its own, while a reply keeps the line's 12 hours", async () => {
    const { bodies, transport } = server(() => false);
    expect((await run(transport, longLine, responses)).message.stopReason).toBe("stop");
    expect(bodies[0]?.prompt_cache_options).toEqual({ ttl: "12h" });
    expect(bodies[0]?.prompt_cache_key).toBe("session-1");

    const summary = await run(transport, longLine, responses, "none");
    expect(summary.message.stopReason).toBe("stop");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty("prompt_cache_options");
    expect(bodies[1]).not.toHaveProperty("prompt_cache_key");
    expect(bodies[1]).not.toHaveProperty("prompt_cache_retention");
  });

  it("lets a reply's server stay silent as long as the session's own limit, and no summary's", async () => {
    const silences: unknown[] = [];
    const transport: CustomApiTransport = {
      async request(...sent) {
        silences.push(sent[6]);
        throw new CustomApiError("server", 503);
      },
      assertSafeOutput() {},
      close() {},
    };
    for (const cache of [{}, { cacheRetention: "none" as const }])
      await customApiStream(async () => ({ transport, release: () => {}, generation: longLine }))(
        responses,
        context,
        { timeoutMs: 420_000, ...cache },
      ).result();
    expect(silences).toEqual([420_000, undefined]);
  });

  it("sends a refused summary once more at the line's own setting, and reports no refusal", async () => {
    const { bodies, transport } = server((sent) => sent === 1);
    const { message, refusals } = await run(transport, longLine, responses, "none");
    expect(message.stopReason).toBe("stop");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty("prompt_cache_options");
    expect(bodies[1]?.prompt_cache_options).toEqual({ ttl: "12h" });
    expect(refusals).toEqual([]);
  });

  it("ends the summary when the line's own setting is refused too", async () => {
    const { bodies, transport } = server(() => true);
    const { message, refusals } = await run(transport, longLine, responses, "none");
    expect(message.errorMessage).toBe("The server refused the request (400).");
    expect(bodies).toHaveLength(2);
    expect(refusals).toHaveLength(1);
  });

  it("sends a refused reply, and a summary on a line at None, only once", async () => {
    const reply = server(() => true);
    await run(reply.transport, longLine, responses);
    expect(reply.bodies).toHaveLength(1);
    const none = server(() => true);
    await run(none.transport, { ...longLine, cacheRetention: "none" }, responses, "none");
    expect(none.bodies).toHaveLength(1);
  });

  it("sends a summary OpenRouter refused for its key only once", async () => {
    const bodies: unknown[] = [];
    const transport: CustomApiTransport = {
      async request(_operation, body) {
        bodies.push(body);
        throw new OpenRouterRefusedError(
          { kind: "spending_limit" },
          new CustomApiError("server", 402),
        );
      },
      assertSafeOutput() {},
      close() {},
    };
    await run(transport, longLine, responses, "none");
    expect(bodies).toHaveLength(1);
  });

  it("asks a Messages line at Short for no cache marks on a summary", async () => {
    const { bodies, transport } = server(() => true);
    const messages: Omit<CustomGeneration, "context"> = {
      protocol: "anthropic-messages",
      model: model.id,
      limits: { context: 200_000, output: 4_096 },
      storage: { kind: "no-store" },
      cacheRetention: "short",
    };
    await run(transport, messages, model, "none");
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[0])).not.toContain("cache_control");
    expect(JSON.stringify(bodies[1])).toContain("cache_control");
  });
});
