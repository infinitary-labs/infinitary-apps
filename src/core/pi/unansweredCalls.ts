import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * What a conversation says for a tool call whose result its file lacks: the
 * app stopped in the middle of it (a quit, a restart or a crash ends the
 * process before the running tool returns), or the disk refused the result.
 * The call may have taken effect - a crewmate may have started - so the
 * answer says the outcome is unknown, never that the call failed, and the
 * model checks before repeating it.
 */
export const UNANSWERED_CALL_TEXT =
  "No result was saved for this call: the app stopped while it was running or could not save its result, so its outcome is unknown. It may have taken effect. Check whether it did before repeating it.";

type MessageEntry = Extract<SessionEntry, { type: "message" }>;

function failedAssistant(entry: MessageEntry): boolean {
  const message = entry.message;
  return (
    message.role === "assistant" &&
    (message.stopReason === "error" || message.stopReason === "aborted")
  );
}

/** What can follow such a call with no answer from the model: a user message, a failed reply, a note of Pi's or ours. */
function refusedTurn(entry: SessionEntry): boolean {
  if (
    entry.type === "custom" ||
    entry.type === "thinking_level_change" ||
    entry.type === "model_change" ||
    entry.type === "usage"
  )
    return true;
  return entry.type === "message" && (entry.message.role === "user" || failedAssistant(entry));
}

/**
 * Answer the tool call on the record's active path that has no saved
 * result, before a session is built from it, and in an open one before its
 * next request (`PiRollingSession.answerLostCalls`). Pi's providers would
 * otherwise send a stand-in "No result provided" (which reads as a failure
 * and invites a duplicate), and a custom API connection refuses the history
 * outright, so every later turn fails (INF-3089).
 *
 * The answer goes right after the call's own results. When the call ends
 * the path, it is appended there. When only turns that never reached the
 * model follow it (a user message and its failed reply, as each refused
 * turn leaves), the path branches after the call, the answer is written,
 * and those messages are written again after it; the old branch stays in
 * the file. Any other later history means a provider already accepted the
 * record with its own stand-in, so that call is left as it is. A save the
 * disk refuses throws and leaves the open conversation's path as it was, so
 * asking again answers the call; what the file took before the refusal stays
 * in it, on a branch of its own. Returns how many calls it answered.
 */
export function answerUnansweredCalls(manager: SessionManager, now = Date.now()): number {
  const path = manager.getBranch();
  for (let index = 0; index < path.length; index++) {
    const entry = path[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant" || failedAssistant(entry))
      continue;
    const calls = entry.message.content.filter((part) => part.type === "toolCall");
    if (calls.length === 0) continue;
    const answered = new Set<string>();
    let end = index;
    for (let next = index + 1; next < path.length; next++) {
      const later = path[next];
      if (later?.type !== "message") continue;
      if (later.message.role !== "toolResult") break;
      answered.add(later.message.toolCallId);
      end = next;
    }
    const missing = calls.filter((call) => !answered.has(call.id));
    if (missing.length === 0) continue;
    const tail = path.slice(end + 1);
    if (!tail.every(refusedTurn)) continue;
    const at = path[end];
    const leaf = path.at(-1);
    if (at && at !== leaf) manager.branch(at.id);
    try {
      for (const call of missing) {
        const answer: ToolResultMessage = {
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: UNANSWERED_CALL_TEXT }],
          isError: true,
          timestamp: now,
        };
        manager.appendMessage(answer);
      }
      writeAgain(manager, tail);
    } catch (error) {
      if (leaf) manager.branch(leaf.id);
      throw error;
    }
    return missing.length;
  }
  return 0;
}

/**
 * Writes what turns the model never answered left (`refusedTurn`) at the
 * branch's end, in its order. A `usage` entry only counts what a request
 * cost, whichever branch holds it, so it is not counted twice.
 */
export function writeAgain(manager: SessionManager, entries: readonly SessionEntry[]): void {
  for (const entry of entries) {
    if (entry.type === "custom") manager.appendCustomEntry(entry.customType, entry.data);
    else if (entry.type === "thinking_level_change")
      manager.appendThinkingLevelChange(entry.thinkingLevel);
    else if (entry.type === "model_change")
      manager.appendModelChange(entry.provider, entry.modelId);
    else if (
      entry.type === "message" &&
      (entry.message.role === "user" || entry.message.role === "assistant")
    )
      manager.appendMessage(entry.message);
  }
}
