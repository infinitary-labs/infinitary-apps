import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { isFramedInput, SERVED_WORDS_MARK } from "@shared/servedFrame";
import {
  type AnsweredCall,
  answerNote,
  editedBlocks,
  inputEdits,
  isLongAnswer,
  newTally,
  wholeFrom,
  worthCutting,
} from "../session/lateTurnCut";

/**
 * A late first mate turn's cut on Pi (`session/lateTurnCut.ts`): Pi's own
 * `context_edit` entries, appended after the conversation. Each says what the
 * model reads in place of one saved message; the message stays in the file as
 * it was, and a session opened again from the file reads the same edits.
 */

const CUT_UNDONE_ENTRY = "late-turn-cut-undone";

type Part = { type?: unknown; text?: unknown };
type Message = {
  role?: unknown;
  content?: unknown;
  toolCallId?: unknown;
  timestamp?: unknown;
};

/**
 * Appends the edits of a cut worth making and answers how to take them back,
 * for a request the provider refuses over them; undefined when the
 * conversation stays whole.
 */
export function cutPiConversation(session: AgentSession): { undo: () => void } | undefined {
  const manager = session.sessionManager;
  const read = manager
    .buildSessionProjection()
    .entries.flatMap(({ sourceEntry, messages }) =>
      sourceEntry.type === "message" && messages.length === 1
        ? [{ id: sourceEntry.id, message: messages[0] as Message }]
        : [],
    );
  const whole = wholeFrom(turnStarts(read.map(({ message }) => message)));
  if (whole === undefined) return undefined;
  const tally = newTally();
  const calls = new Map<string, AnsweredCall>();
  const edits: { id: string; content: unknown }[] = [];
  for (const { id, message } of read.slice(0, whole)) {
    collectCalls(message, calls);
    const blocks = textsOf(message.content);
    const words = blocks.join("");
    if (message.role === "toolResult" && isLongAnswer(words)) {
      const note = answerNote(
        calls.get(String(message.toolCallId)),
        words.length,
        Number(message.timestamp),
      );
      tally.removed += words.length - note.length;
      const others = partsOf(message.content).filter((part) => part.type !== "text");
      edits.push({ id, content: [{ type: "text", text: note }, ...others] });
    } else if (message.role === "user") {
      const cuts = inputEdits(words, tally);
      if (cuts.length > 0)
        edits.push({ id, content: withTexts(message.content, editedBlocks(blocks, cuts)) });
    }
  }
  if (!worthCutting(tally)) return undefined;
  const before = manager.getLeafId();
  const show = () => {
    session.agent.state.messages = manager.buildSessionProjection().messages;
  };
  const undo = () => {
    if (before === null) return;
    // The edits belong to the branch they were appended to: a leaf before them reads none.
    manager.branch(before);
    // A session opened again goes on from the file's last entry, so one stands on the whole branch.
    manager.appendCustomEntry(CUT_UNDONE_ENTRY);
    show();
  };
  try {
    for (const { id, content } of edits)
      manager.appendContextEdit(id, { content } as Parameters<typeof manager.appendContextEdit>[1]);
    show();
  } catch (error) {
    undo();
    throw error;
  }
  return { undo };
}

/**
 * Where each turn starts: an input the app served once the answer before it
 * had ended. Pi keeps a steer as the same user message, so one read after the
 * model had finished counts as a turn of its own.
 */
function turnStarts(messages: readonly Message[]): number[] {
  const starts: number[] = [];
  let ended = true;
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant")
      ended = !partsOf(message.content).some((part) => part.type === "toolCall");
    else if (message.role === "toolResult") ended = false;
    else if (message.role === "user" && ended && isFramedInput(textsOf(message.content).join(""))) {
      starts.push(index);
      ended = false;
    }
  }
  return starts;
}

function partsOf(content: unknown): Part[] {
  return Array.isArray(content) ? (content as Part[]) : [];
}

function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  return partsOf(content).flatMap((part) =>
    part.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
}

function collectCalls(message: Message, calls: Map<string, AnsweredCall>): void {
  if (message.role !== "assistant") return;
  for (const part of partsOf(message.content)) {
    const call = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
    if (call.type === "toolCall")
      calls.set(String(call.id), { name: String(call.name), input: call.arguments });
  }
}

function withTexts(content: unknown, texts: readonly string[]): unknown {
  if (typeof content === "string") return texts[0] ?? "";
  let next = 0;
  return partsOf(content).flatMap((part) => {
    if (part.type !== "text" || typeof part.text !== "string") return [part];
    const text = texts[next++] ?? "";
    if (text === part.text) return [part];
    return text.replaceAll(SERVED_WORDS_MARK, "").trim() === "" ? [] : [{ ...part, text }];
  });
}
