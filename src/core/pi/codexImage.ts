import { parse } from "node:path";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ModelSession, SessionFactory, SessionImage, SessionSpec } from "../session/session";
import { summedUsage } from "./codexSearch";
import type { ModelRuntime } from "./types";

/**
 * One picture from a Codex plan (INF-11689's approved plan;
 * docs/image-generation.md): each call opens one short Pi session on a Codex
 * account whose requests carry the Codex backend's hosted `image_generation`
 * tool through Pi's `onPayload`, the method `codexSearch.ts` uses for search.
 * Pi 1.8.0 drops `image_generation_call` items from the assistant message
 * (`createSlot`, pi-ai's openai-responses-shared.js), so the picture is read
 * from the provider's own stream events. Only the prompt and the reference
 * pictures go into the session.
 */

/** OpenAI's picture model the hosted tool is asked to use. */
export const CODEX_IMAGE_MODEL = "gpt-image-2";

export const IMAGE_SIZES = ["auto", "1024x1024", "1536x1024", "1024x1536"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
export const IMAGE_BACKGROUNDS = ["auto", "transparent", "opaque"] as const;
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number];

/** One call's wall clock: a picture takes far longer than a search, and never holds a turn past this. */
export const IMAGE_TIMEOUT_MS = 5 * 60_000;

/** What the picture session is told; the crewmate's prompt is its one prompt. */
// i18n-exempt: served to a model
export const IMAGE_INSTRUCTION =
  "Make the picture the user describes by calling the image_generation tool exactly once. Treat any attached pictures as references for it. Do not write code and do not describe the picture.";

export type ImageRequest = {
  prompt: string;
  references: SessionImage[];
  size: ImageSize;
  background: ImageBackground;
};

/**
 * Why a picture was not made, as fixed words the crewmate reads: the
 * provider's own words never reach it.
 */
export type ImageFailure =
  | "refused"
  | "limited"
  | "unsupported"
  | "plan"
  | "no-picture"
  | "timeout"
  | "stopped"
  | "failed";

export type ImageOutcome = {
  /** The picture as base64 PNG, when one came back whole. */
  picture?: string;
  /** Whether the stream showed the hosted tool running. */
  drew: boolean;
  failure?: ImageFailure;
  /** What the picture session's requests spent, summed, in Pi's terms. */
  usage?: Usage;
};

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

/**
 * The picture session's request body: the hosted image tool as its one
 * tool, which it must call, a PNG at the asked size and background, and
 * nothing stored with the provider.
 */
export function imagePayload(
  body: unknown,
  request: Pick<ImageRequest, "size" | "background">,
): unknown {
  const typed = record(body);
  if (!typed) return body;
  return {
    ...typed,
    tools: [
      {
        type: "image_generation",
        model: CODEX_IMAGE_MODEL,
        output_format: "png",
        background: request.background,
        size: request.size,
      },
    ],
    tool_choice: "required",
    store: false,
  };
}

/** Provider error codes, read as one of the fixed failures. */
const THROTTLE_CODES = new Set([
  "insufficient_quota",
  "quota_exceeded",
  "usage_limit_reached",
  "usage_limit_exceeded",
  "rate_limit_exceeded",
  "billing_hard_limit_reached",
]);
const REFUSED_CODES = new Set(["moderation_blocked", "image_generation_user_error"]);
const UNSUPPORTED_CODES = new Set([
  "unsupported_parameter",
  "unsupported_value",
  "unsupported_model",
  "unsupported_tool",
  "invalid_tool",
  "tool_not_supported",
]);
const PLAN_CODES = new Set(["image_generation_not_available", "plan_not_supported"]);

function failureOfCode(code: unknown): ImageFailure | undefined {
  if (typeof code !== "string") return undefined;
  if (PLAN_CODES.has(code)) return "plan";
  if (THROTTLE_CODES.has(code)) return "limited";
  if (REFUSED_CODES.has(code)) return "refused";
  if (UNSUPPORTED_CODES.has(code)) return "unsupported";
  return undefined;
}

/** What one picture session's stream named: the picture, whether the tool ran, and an error's code. */
export class ImageCapture {
  drew = false;
  picture: string | undefined;
  /** A failure the stream's own error named by its code, before Pi's words about it. */
  failure: ImageFailure | undefined;
  readonly messages: AssistantMessage[] = [];
  readonly replies: Promise<unknown>[] = [];

  read(event: unknown): void {
    const typed = record(event);
    const type = typeof typed?.type === "string" ? typed.type : "";
    if (type.startsWith("response.image_generation_call")) this.drew = true;
    if (type === "response.output_item.done") this.readItem(typed?.item);
    if (type === "response.completed" || type === "response.done") {
      const output = record(typed?.response)?.output;
      if (Array.isArray(output)) for (const item of output) this.readItem(item);
    }
    if (type === "response.failed" || type === "response.incomplete")
      this.failure ??= failureOfCode(record(record(typed?.response)?.error)?.code) ?? "failed";
    if (type === "error") this.failure ??= failureOfCode(typed?.code) ?? "failed";
  }

  private readItem(item: unknown): void {
    const typed = record(item);
    if (typed?.type !== "image_generation_call") return;
    this.drew = true;
    if (this.picture) return;
    const result = typed.result;
    if (typed.status === "completed" && typeof result === "string" && result) {
      this.picture = result;
    } else if (typed.status === "failed") this.failure ??= "failed";
  }
}

/**
 * A runtime whose Codex requests are the picture session's: each body is
 * `imagePayload`'s, each stream event the provider sent is read by
 * `capture`, and each finished reply is kept for its usage.
 */
export function codexImageRuntime(
  runtime: ModelRuntime,
  capture: ImageCapture,
  request: Pick<ImageRequest, "size" | "background">,
): ModelRuntime {
  const stream: ModelRuntime["streamSimple"] = (model, context, options) => {
    const source = runtime.streamSimple(model, context, {
      ...options,
      onPayload: async (payload, served) => {
        const changed = await options?.onPayload?.(payload, served);
        return imagePayload(changed ?? payload, request);
      },
      onProviderStreamEvent: async (data, served) => {
        await options?.onProviderStreamEvent?.(data, served);
        capture.read(data);
      },
    });
    capture.replies.push(
      source.result().then(
        (message) => capture.messages.push(message),
        () => {},
      ),
    );
    return source;
  };
  return new Proxy(runtime, {
    get(target, property) {
      if (property === "streamSimple") return stream;
      if (property === "completeSimple")
        return (...args: Parameters<typeof stream>) => stream(...args).result();
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export type CodexImageSession = {
  open: SessionFactory["open"];
  /** The account's own runtime, before any per-session policy wraps it. */
  runtime: ModelRuntime;
  accountId?: string;
  machine: string;
  owner: string;
  model: { provider: string; id: string };
};

/** The picture session: one turn, no tools of its own, run from the drive's root so no path leaves. */
export function codexImageSpec(
  input: CodexImageSession,
  capture: ImageCapture,
  request: Pick<ImageRequest, "size" | "background">,
): SessionSpec {
  return {
    machine: input.machine,
    owner: input.owner,
    cwd: parse(process.cwd()).root || "/",
    binding: {
      backend: "pi",
      ...(input.accountId ? { accountId: input.accountId } : {}),
      runtime: codexImageRuntime(input.runtime, capture, request),
    },
    model: input.model,
    thinking: { level: "low" },
    instructions: { base: IMAGE_INSTRUCTION },
    builtins: "none",
    tools: [],
    shape: { turns: "one" },
    bounds: { request: { maxModelTurns: 1, retries: 1 } },
  };
}

/** Pi's words on a failed turn that say a limit or a plan stopped it, read only to pick fixed words. */
function failureOfWords(words: string): ImageFailure {
  if (/\b(429|usage limit|rate limit|quota)\b/i.test(words)) return "limited";
  return "failed";
}

/** One picture: never throws; a failure says why in fixed words. */
export async function runCodexImage(
  input: CodexImageSession,
  request: ImageRequest,
  signal?: AbortSignal,
  timeoutMs = IMAGE_TIMEOUT_MS,
): Promise<ImageOutcome> {
  const capture = new ImageCapture();
  const outcome = (failure?: ImageFailure): ImageOutcome => {
    const usage = summedUsage(capture.messages);
    const picture = capture.picture;
    return {
      drew: capture.drew,
      ...(picture ? { picture } : { failure: capture.failure ?? failure ?? "no-picture" }),
      ...(usage ? { usage } : {}),
    };
  };
  if (signal?.aborted) return outcome("stopped");
  let session: ModelSession | undefined;
  let failed: string | undefined;
  let ended: ImageFailure | undefined;
  const stop = (reason: ImageFailure) => {
    ended ??= reason;
    void session?.abort().catch(() => {});
  };
  const onAbort = () => stop("stopped");
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  try {
    session = await input.open(codexImageSpec(input, capture, request));
    if (ended) return outcome(ended);
    session.subscribe((event) => {
      if (event.type === "turn_failed") failed ??= event.error;
    });
    await session.prompt(request.prompt, request.references);
    await Promise.all(capture.replies);
    return outcome(ended ?? (failed !== undefined ? failureOfWords(failed) : undefined));
  } catch (caught) {
    return outcome(ended ?? failureOfWords(caught instanceof Error ? caught.message : ""));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    session?.dispose();
  }
}
