import { type AssistantMessage, appendAssistantMessageDiagnostic } from "@earendil-works/pi-ai";
import { hideKeys } from "../keyFormats";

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
/** The reasons Pi's adapter maps on lines of their own; each already names its cause. */
const EXPLAINED_REASONS = new Set(["content_filter", "network_error"]);
const KEPT_CHUNKS = 4;
/**
 * The only fields whose words are kept: the stream's own structure and what a
 * provider names a failure with. Every other string becomes its length, so no
 * reply text, tool input or echoed header reaches the session file twice.
 */
const STRUCTURE_FIELDS = new Set([
  "id",
  "object",
  "model",
  "role",
  "type",
  "name",
  "finish_reason",
  "native_finish_reason",
  "system_fingerprint",
  "service_tier",
  "provider",
  "error",
  "code",
  "message",
  "reason",
  "status",
]);
const LONGEST_KEPT_STRING = 500;

export interface FinishReasonTrail {
  /** One raw provider stream event, as Pi's `onProviderStreamEvent` hands it. */
  keep(event: unknown): void;
  /** Called with the request's final message before Pi emits its end, so the diagnostic is saved with it. */
  recordOn(message: AssistantMessage): void;
}

export function finishReasonTrail(): FinishReasonTrail {
  const last: unknown[] = [];
  let finishing: unknown;
  let seen = 0;
  return {
    keep(event) {
      seen++;
      last.push(event);
      if (last.length > KEPT_CHUNKS) last.shift();
      if (namesFinishReason(event)) finishing = event;
    },
    recordOn(message) {
      const reason = unexplainedFinishReason(message);
      if (reason === undefined) return;
      let lastChunks: Json[];
      let finishChunk: Json | undefined;
      try {
        lastChunks = last.map((event) => withoutReplyText(event) ?? null);
        // Usage-only chunks after it must not push out the chunk that ended the reply.
        if (finishing !== undefined && !last.includes(finishing))
          finishChunk = withoutReplyText(finishing) ?? null;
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
          ...(finishChunk !== undefined ? { finishChunk } : {}),
          lastChunks,
        },
      });
    },
  };
}

function namesFinishReason(event: unknown): boolean {
  const choices = (event as { choices?: unknown } | null)?.choices;
  return (
    Array.isArray(choices) &&
    choices.some(
      (choice) => typeof (choice as { finish_reason?: unknown } | null)?.finish_reason === "string",
    )
  );
}

function unexplainedFinishReason(message: AssistantMessage): string | undefined {
  if (message.stopReason !== "error" || !message.errorMessage?.startsWith(FINISH_REASON_ERROR))
    return undefined;
  const reason =
    message.rawStopReason ?? message.errorMessage.slice(FINISH_REASON_ERROR.length).split(/\s/)[0];
  if (!reason) return undefined;
  // OpenRouter's native reason follows a dot: "content_filter.SAFETY".
  return EXPLAINED_REASONS.has(reason.split(".")[0] ?? reason) ? undefined : reason;
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const charCount = (text: string) => `[${text.length} chars]`;

function withoutReplyText(value: unknown, key?: string): Json | undefined {
  if (typeof value === "string") {
    if (key === undefined || !STRUCTURE_FIELDS.has(key)) return charCount(value);
    const shown = hideKeys(value);
    return shown.length > LONGEST_KEPT_STRING
      ? `${shown.slice(0, LONGEST_KEPT_STRING)}… ${charCount(shown)}`
      : shown;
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
