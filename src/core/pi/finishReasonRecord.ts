import { type AssistantMessage, appendAssistantMessageDiagnostic } from "@earendil-works/pi-ai";

/**
 * Pi's OpenAI-compatible adapter turns a finish reason it has no meaning for
 * into "Provider finish_reason: <reason>" and keeps nothing else the provider
 * sent. GitHub Copilot's Gemini route ends replies with `finish_reason:
 * "error"` and no cause in the text, so the failed message carries the raw
 * ending of its stream as a diagnostic, which Pi saves with the message in
 * the session file.
 */
export const FINISH_REASON_DIAGNOSTIC = "provider_finish_reason";

// i18n-exempt: Pi's own failure text, matched, never shown from here
const FINISH_REASON_ERROR = "Provider finish_reason: ";
/** A content filter is its own cause; every other unmapped reason is not. */
const EXPLAINED_REASONS = new Set(["content_filter"]);
const KEPT_CHUNKS = 4;
/** The message already holds these texts; the record keeps only their length. */
const REPLY_TEXT_FIELDS = new Set([
  "content",
  "refusal",
  "reasoning",
  "reasoning_content",
  "reasoning_text",
  "reasoning_opaque",
  "arguments",
  "text",
]);
const LONGEST_KEPT_STRING = 500;

export interface FinishReasonTrail {
  /** One raw provider stream event, as Pi's `onProviderStreamEvent` hands it. */
  see(event: unknown): void;
  /** Called with the request's final message before Pi emits its end, so the diagnostic is saved with it. */
  attach(message: AssistantMessage): void;
}

export function finishReasonTrail(): FinishReasonTrail {
  const last: unknown[] = [];
  let seen = 0;
  return {
    see(event) {
      seen++;
      last.push(event);
      if (last.length > KEPT_CHUNKS) last.shift();
    },
    attach(message) {
      const reason = unexplainedFinishReason(message);
      if (reason === undefined) return;
      let lastChunks: Json[];
      try {
        lastChunks = last.map((event) => withoutReplyText(event) ?? null);
      } catch (error) {
        // The observer's ledger bookkeeping runs after this; a copy that throws must not skip it.
        console.warn("[finish-reason] could not copy the stream's last chunks", error);
        return;
      }
      appendAssistantMessageDiagnostic(message, {
        type: FINISH_REASON_DIAGNOSTIC,
        timestamp: Date.now(),
        details: {
          finishReason: reason,
          ...(message.responseId ? { responseId: message.responseId } : {}),
          chunks: seen,
          lastChunks,
        },
      });
    },
  };
}

function unexplainedFinishReason(message: AssistantMessage): string | undefined {
  if (message.stopReason !== "error" || !message.errorMessage?.startsWith(FINISH_REASON_ERROR))
    return undefined;
  const reason = message.rawStopReason ?? message.errorMessage.slice(FINISH_REASON_ERROR.length);
  return EXPLAINED_REASONS.has(reason) ? undefined : reason;
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const charCount = (text: string) => `[${text.length} chars]`;

function withoutReplyText(value: unknown, key?: string): Json | undefined {
  if (typeof value === "string") {
    if (key !== undefined && REPLY_TEXT_FIELDS.has(key)) return charCount(value);
    return value.length > LONGEST_KEPT_STRING
      ? `${value.slice(0, LONGEST_KEPT_STRING)}… ${charCount(value)}`
      : value;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => withoutReplyText(item, key) ?? null);
  if (typeof value !== "object") return undefined;
  const kept: { [key: string]: Json } = {};
  for (const [field, item] of Object.entries(value)) {
    const copy = withoutReplyText(item, field);
    if (copy !== undefined) kept[field] = copy;
  }
  return kept;
}
