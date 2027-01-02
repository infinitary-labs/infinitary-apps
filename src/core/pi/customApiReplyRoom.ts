import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { CustomApiError } from "./customApiPolicy";
import type { CustomApiProtocol } from "./customApiProtocol";
import { MIN_UNTRIMMED_REPLY_ROOM } from "./summaryRoom";

/**
 * A custom connection's own refusal of a request Pi's clamp left no usable
 * reply room (outside issue #3135). It never reached the server, so it says
 * nothing about what the server would answer.
 */
export class CustomReplyRoomError extends CustomApiError {
  constructor() {
    super("context-limit");
  }
}

/**
 * Whether a connection refuses a request itself for its reply room: Pi's clamp
 * trimmed a usable allowance below `MIN_UNTRIMMED_REPLY_ROOM`, which a gateway
 * may answer with a plain 400, and a summary of earlier turns can make room.
 * The request's writer (`readCustomApiWithPi`) and the check before a prompt
 * (`PiRollingSession.fitsWindow`) both read it, so they agree on every prompt.
 */
export function refusesForReplyRoom(request: {
  protocol: CustomApiProtocol;
  asked: number;
  sent: number;
  messages: readonly Message[];
  readsPictures: boolean;
}): boolean {
  const { messages } = request;
  if (request.protocol === "openai-responses") return false;
  if (request.asked < MIN_UNTRIMMED_REPLY_ROOM || request.sent >= MIN_UNTRIMMED_REPLY_ROOM)
    return false;
  if (!messages.some((message) => message.role === "assistant")) return false;
  // Pi's fixed picture estimate can exhaust the reply allowance even for a
  // few small crops. Without a measured count, the server decides if these fit.
  const pictures = request.readsPictures && messages.some(holdsPicture);
  return !pictures || estimateContextTokens([...messages]).lastUsageIndex !== null;
}

function holdsPicture({ content }: Message): boolean {
  return typeof content !== "string" && content.some((part) => part.type === "image");
}

/** The diagnostic a turn's message carries that refusal in, beside its words. */
export const CUSTOM_REPLY_ROOM_DIAGNOSTIC = "custom_api_reply_room";

/** Whether the connection refused this turn's request itself, so no server answered it. */
export function refusedForReplyRoom(message: Pick<AssistantMessage, "diagnostics">): boolean {
  return (message.diagnostics ?? []).some(({ type }) => type === CUSTOM_REPLY_ROOM_DIAGNOSTIC);
}
