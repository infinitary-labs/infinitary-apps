import { type AssistantMessage, appendAssistantMessageDiagnostic } from "@earendil-works/pi-ai";
import { redactDeep, redactObserveText } from "../observe/redact";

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
/**
 * The reasons Pi's adapter maps on lines of their own; each already names its
 * cause. OpenRouter's native reason may follow in parentheses.
 */
const EXPLAINED = /^(content_filter|network_error)( \(native_finish_reason: .*\))?$/;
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
      try {
        if (endsReply(event)) finishing = event;
      } catch {
        // A raw event whose getter throws must not stop Pi's stream; it is simply not the ending.
      }
    },
    recordOn(message) {
      const reason = unexplainedFinishReason(message);
      if (reason === undefined) return;
      let lastChunks: Json[];
      let finishChunk: Json | undefined;
      try {
        // redactDeep also hides whatever sits under a credential-named field, such as `session`.
        lastChunks = redactDeep(last.map((event) => structureOnly(event) ?? null));
        // Usage-only chunks after it must not push out the chunk that ended the reply.
        if (finishing !== undefined && !last.includes(finishing))
          finishChunk = redactDeep(structureOnly(finishing) ?? null);
      } catch {
        // The observer's ledger bookkeeping runs after this; a copy that throws must not skip it.
        // The error itself is not logged: it may carry the words the copy keeps out.
        console.warn("[finish-reason] could not copy the stream's last chunks");
        return;
      }
      appendAssistantMessageDiagnostic(message, {
        type: FINISH_REASON_DIAGNOSTIC,
        timestamp: Date.now(),
        details: {
          finishReason: redactedAndCut(reason),
          ...(message.responseId ? { responseId: redactedAndCut(message.responseId) } : {}),
          chunks: seen,
          ...(finishChunk !== undefined ? { finishChunk } : {}),
          lastChunks,
        },
      });
    },
  };
}

/** Pi's adapter reads only the first choice, and only a non-empty finish reason ends the reply. */
function endsReply(event: unknown): boolean {
  const choices = (event as { choices?: unknown } | null)?.choices;
  const reason = Array.isArray(choices)
    ? (choices[0] as { finish_reason?: unknown } | null)?.finish_reason
    : undefined;
  return typeof reason === "string" && reason.length > 0;
}

function unexplainedFinishReason(message: AssistantMessage): string | undefined {
  if (message.stopReason !== "error" || !message.errorMessage?.startsWith(FINISH_REASON_ERROR))
    return undefined;
  const named = message.errorMessage.slice(FINISH_REASON_ERROR.length);
  if (!named || EXPLAINED.test(named)) return undefined;
  return message.rawStopReason || named.split(/\s/)[0] || undefined;
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const charCount = (text: string) => `[${text.length} chars]`;

/** Redacted before the cut, so a cut never leaves part of a credential. */
const redactedAndCut = (text: string) => {
  const shown = redactObserveText(text);
  return shown.length > LONGEST_KEPT_STRING
    ? `${shown.slice(0, LONGEST_KEPT_STRING)}… ${charCount(shown)}`
    : shown;
};

function structureOnly(value: unknown, key?: string): Json | undefined {
  if (typeof value === "string")
    return key !== undefined && STRUCTURE_FIELDS.has(key)
      ? redactedAndCut(value)
      : charCount(value);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => structureOnly(item, key) ?? null);
  if (typeof value !== "object") return undefined;
  const copy: { [key: string]: Json } = {};
  for (const [field, item] of Object.entries(value)) {
    const shown = structureOnly(item, field);
    // Not cut: two long field names must stay two fields.
    if (shown !== undefined) copy[redactObserveText(field)] = shown;
  }
  return copy;
}
