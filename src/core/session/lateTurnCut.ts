import { servedNumber } from "@shared/i18n/format";
import { FENCE_OPENING, fenceReminder } from "@shared/outsideData";
import { parseServedInput } from "@shared/servedFrame";
import { cutText } from "@shared/textCut";
import { APP_COMMAND_TOOL_NAME } from "../axi/names";
import { formatServedLocalTime } from "../prompts/timeZone";
import { bareToolName } from "../storage/sessionReader";

/**
 * What a first mate's late turn leaves out (docs/orchestrator-contract.md,
 * "A late turn's cut"). A turn that starts an hour or more after the last
 * request finds no prompt cache on any provider, so the provider reads the
 * whole conversation at full price; the turn goes on in a cut copy instead.
 * Long tool answers and older app state become notes, and a long crew report
 * keeps its start. Everything else stays as it was: the captain's words, the
 * first mate's own words and calls, short answers, the last summary and the
 * last turns.
 *
 * This file decides on text alone. `claudeCutCopy.ts` and `piLateTurnCut.ts`
 * apply it to a saved conversation in each backend's own shape.
 */

/** The shortest gap from the last request's start to a turn that cuts: the hour Claude's cache lasts. */
export const LATE_TURN_MS = 60 * 60_000;

/** A tool answer longer than this goes. */
export const LONG_ANSWER_CHARS = 2_000;

/** A crew report longer than this keeps only its start. */
export const LONG_REPORT_CHARS = 400;
export const REPORT_KEPT_CHARS = 200;

/** How many of the last turns stay whole. */
export const WHOLE_TURNS = 3;

/** The least a cut must take off a turn's first request; a smaller one stays whole. */
export const CUT_LEAST_TOKENS = 25_000;

/** Characters a token holds in tool answers and app state, measured over the first mate's own requests (INF-18587). */
const CHARS_PER_TOKEN = 2.4;

export const STATE_NOTE =
  // i18n-exempt: read by the first mate in its own conversation, never by a person
  "[fm-op] The app left out this earlier copy of its state after a quiet spell; you read it then. The newest complete state later in this conversation stands in its place.";

/** The tool call an answer belongs to, as either backend keeps it. */
export type AnsweredCall = { name: string; input: unknown };

/** What a cut took off, in characters. */
export type CutTally = {
  removed: number;
  /** The longest state message met: about what the one fresh state sent with the turn adds back. */
  state: number;
};

export function newTally(): CutTally {
  return { removed: 0, state: 0 };
}

/** Whether the turn's request, with its fresh state added, gets enough smaller to be worth a cut. */
export function worthCutting(tally: CutTally): boolean {
  return (tally.removed - tally.state) / CHARS_PER_TOKEN >= CUT_LEAST_TOKENS;
}

export function isLongAnswer(text: string): boolean {
  return text.length > LONG_ANSWER_CHARS;
}

/**
 * The note in a long answer's place. It says first that the answer was read,
 * since a model that finds only "left out" concludes it never saw it.
 */
export function answerNote(call: AnsweredCall | undefined, chars: number, at: number): string {
  // i18n-exempt: read by the first mate in its own conversation, never by a person
  const ran = call ? `\`${commandName(call)}\`` : "this call";
  // i18n-exempt: read by the first mate in its own conversation, never by a person
  return `[You ran ${ran}${whenRan(at)} and read its whole answer, ${servedNumber(chars)} characters, in that turn. The app has since put this note in the answer's place, after a quiet spell. What you said and did from it stands: never say you did not read it. For a detail you no longer hold, make the same call again.]`;
}

function whenRan(at: number): string {
  if (!Number.isFinite(at)) return "";
  return ` at ${formatServedLocalTime(at)}`;
}

/**
 * The tool, and for a command line its first two words: the call itself stays
 * whole just above the note, and its other words can come from outside.
 */
function commandName(call: AnsweredCall): string {
  const name = bareToolName(call.name);
  const line = (call.input as { command?: unknown } | null | undefined)?.command;
  if (name !== APP_COMMAND_TOOL_NAME || typeof line !== "string") return name;
  const words = /^\s*([a-z][a-z-]*)(?:\s+([a-z][a-z_-]*))?/.exec(line);
  return words ? [words[1], words[2]].filter(Boolean).join(" ") : name;
}

/** One stretch of an input's text and what stands in its place. */
export type TextEdit = { start: number; end: number; text: string };

/**
 * What goes from one input the app served: each state message, and the rest
 * of each long crew report. Every other segment, the frame's own headers
 * included, stays. Text that is no served input is left whole.
 */
export function inputEdits(text: string, tally: CutTally): TextEdit[] {
  const edits: TextEdit[] = [];
  for (const segment of parseServedInput(text) ?? []) {
    let edit: TextEdit | undefined;
    if (segment.kind === "context") {
      tally.state = Math.max(tally.state, segment.body.length);
      edit = { start: segment.start, end: segment.end, text: STATE_NOTE };
    } else if (segment.origin === "crewmate-report" && segment.body.length > LONG_REPORT_CHARS) {
      const kept = reportStart(segment.body);
      edit = {
        start: segment.start + kept.length,
        end: segment.end,
        text: reportNote(segment.body, segment.body.length - kept.length),
      };
    }
    if (!edit || edit.text.length >= edit.end - edit.start) continue;
    tally.removed += edit.end - edit.start - edit.text.length;
    edits.push(edit);
  }
  return edits;
}

/** A report's first characters, ending before any passage from outside rather than inside it. */
function reportStart(body: string): string {
  let end = cutText(body, REPORT_KEPT_CHARS).length;
  for (const found of body.matchAll(new RegExp(FENCE_OPENING.source, "g"))) {
    const reminder = `${fenceReminder(found[1] ?? "", found[2] ?? "")}\n`;
    const at = found.index - reminder.length;
    end = Math.min(end, at >= 0 && body.startsWith(reminder, at) ? at : found.index);
  }
  return body.slice(0, end);
}

/** The task a crew report names in the app's own opening words (`reportWakes.ts`). */
const REPORT_TASK = /\btask ([0-9a-f]{8}|[A-Z][A-Z0-9]*-\d+)\b/;

function reportNote(body: string, chars: number): string {
  const task = REPORT_TASK.exec(body)?.[1];
  // i18n-exempt: read by the first mate in its own conversation, never by a person
  return `… [You read the other ${servedNumber(chars)} characters of this report then; the app has since left them out. ${task ? `Read task ${task}` : "Read its task"} for them.]`;
}

/**
 * An input's text blocks after its edits. Offsets run over the blocks joined
 * with nothing between them, as the frame reads them; an edit across blocks
 * puts its note in the first and takes the rest of the stretch from the
 * others. A block left with no text goes, since a provider refuses an empty one.
 */
export function editedBlocks(blocks: readonly string[], edits: readonly TextEdit[]): string[] {
  let from = 0;
  return blocks.map((block) => {
    const base = from;
    from += block.length;
    let out = "";
    let at = 0;
    for (const edit of edits) {
      const start = Math.max(edit.start - base, 0);
      const end = Math.min(edit.end - base, block.length);
      if (end <= start) continue;
      out += block.slice(at, start) + (edit.start >= base ? edit.text : "");
      at = end;
    }
    return out + block.slice(at);
  });
}

/**
 * Where the part that stays whole begins: the start of the last whole turn
 * but `WHOLE_TURNS - 1`, or undefined when the conversation has no turn
 * before those.
 */
export function wholeFrom(turnStarts: readonly number[]): number | undefined {
  return turnStarts.length > WHOLE_TURNS ? turnStarts.at(-WHOLE_TURNS) : undefined;
}
