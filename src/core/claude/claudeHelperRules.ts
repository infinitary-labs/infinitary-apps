import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import type { SessionSpec } from "../session/session";
import {
  type ClaudeProjectResources,
  claudeProjectInstructionsText,
} from "./claudeProjectResources";

/**
 * What a helper of a Claude crewmate, a subagent its Agent tool starts, is
 * given to work by. The client writes a helper's system prompt itself and
 * carries nothing of the crewmate's into it, so each helper gets the app's
 * consent rules, the standing directions as they stand, the working copy's
 * instruction file and the person's own instructions through the client's
 * SubagentStart hook, or with its prompt where the client asks no hook (docs/claude-client.md, "The
 * crewmate on Claude").
 */

/** The helper type that starts as a copy of its crewmate's conversation, which holds all of it already. */
const FORK = "fork";

/**
 * Whether an Agent call names `web-fetch`, the helper type the client starts
 * without asking SubagentStart. The client takes the name in any case and with
 * any separator, such as `Web Fetch` (both measured on 2.1.234 and 2.1.358).
 */
const namesWebFetch = (type: unknown) =>
  typeof type === "string" && type.toLowerCase().replace(/[^a-z]/g, "") === "webfetch";

/**
 * The most characters one hook answer carries. The client keeps an answer
 * over 10,000 in a file and shows the helper its first 2,000 (measured on
 * 2.1.234 and 2.1.358), so a longer text goes in parts, one answer each.
 */
export const HELPER_PART_CHARACTERS = 9_000;

/** Parts held open beyond what the files need at the attach, for directions, which change while the client runs. */
const DIRECTIONS_PARTS = 24;

/** How long a helper's start waits for the directions. */
const DIRECTIONS_WAIT_MS = 10_000;

/** What a helper is told when the standing directions could not be read for it. */
// i18n-exempt: served only to a crewmate's helper models
export const HELPER_DIRECTIONS_UNREAD =
  "The captain's standing directions could not be read for you just now. Before any step that changes something outside this working copy, stop and end with an answer that names it, so the crewmate, who holds the directions, can check it.";

// i18n-exempt: served only to a crewmate's helper models
const DIRECTIONS_CHANGED =
  "The standing directions changed since you were last given them. These replace every earlier copy:";
// i18n-exempt: served only to a crewmate's helper models
const NO_DIRECTIONS = "No standing direction holds now.";

/** `text` cut into parts of at most `most` characters, at a line's end where one is near, that join back to it. */
export function helperParts(text: string, most = HELPER_PART_CHARACTERS): string[] {
  const parts: string[] = [];
  let from = 0;
  while (from < text.length) {
    let to = Math.min(text.length, from + most);
    if (to < text.length) {
      const line = text.lastIndexOf("\n", to - 1) + 1;
      if (line > from + most / 2) to = line;
      else if (to - 1 > from && isHighSurrogate(text.charCodeAt(to - 1))) to--;
    }
    parts.push(text.slice(from, to));
    from = to;
  }
  return parts;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** The parts as the hooks answer them, numbered, and never more than `slots` of them. */
export function helperAnswers(text: string, slots: number): string[] {
  const parts = helperParts(text);
  // i18n-exempt: served only to a crewmate's helper models
  const cut =
    parts.length > slots
      ? " The rest did not fit: open your answer by saying so, so the crewmate can give it to you."
      : "";
  const served = parts.slice(0, slots);
  // i18n-exempt: served only to a crewmate's helper models
  return served.map((part, index) =>
    parts.length === 1
      ? part
      : `[The rules you work by, part ${index + 1} of ${served.length}.${index === 0 ? cut : ""}]\n${part}`,
  );
}

export type ClaudeHelperRulesHooks = {
  /** SubagentStart's, one per part of the text. */
  starts: HookCallback[];
  /** PreToolUse's, which puts the text after the prompt of a helper whose start asks no hook. */
  calls: HookCallback[];
};

/** The hooks that hand each helper of a coding session its rules. */
export function claudeHelperRulesHooks(
  helpers: SessionSpec["helpers"],
  project:
    | Pick<ClaudeProjectResources, "instructions" | "skippedText" | "personalInstructions">
    | undefined,
  waitMs = DIRECTIONS_WAIT_MS,
): ClaudeHelperRulesHooks {
  const files = [
    ...(project?.instructions ? [claudeProjectInstructionsText(project.instructions)] : []),
    ...(project?.skippedText ? [project.skippedText] : []),
    ...(project?.personalInstructions ? [project.personalInstructions] : []),
  ];
  const rules = helpers ? [helpers.rules] : [];
  if (files.length === 0 && rules.length === 0) return { starts: [], calls: [] };
  const directions = helpers?.directions && directionsReader(helpers.directions, waitMs);
  // Each helper's directions as it last read them: a crewmate can write to a
  // helper that ended, whose conversation still holds all it was given.
  const held = new Map<string, string | undefined>();
  const whole = (standing: string | undefined) =>
    [...rules, ...(standing ? [standing] : []), ...files].join("\n\n");
  const read = async (helper: string): Promise<string> => {
    const standing = await directions?.();
    const resumed = held.has(helper);
    const unchanged = held.get(helper) === standing;
    held.set(helper, standing);
    if (resumed) return unchanged ? "" : `${DIRECTIONS_CHANGED}\n\n${standing ?? NO_DIRECTIONS}`;
    return whole(standing);
  };
  const call: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Agent") return {};
    const asked = input.tool_input as { subagent_type?: unknown; prompt?: unknown };
    if (!namesWebFetch(asked.subagent_type) || typeof asked.prompt !== "string") return {};
    const prompt = `${asked.prompt}\n\n${whole(await directions?.())}`;
    return {
      hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...asked, prompt } },
    };
  };
  const slots =
    helperParts([...rules, ...files].join("\n\n")).length + (directions ? DIRECTIONS_PARTS : 1);
  // The client asks every hook of one start at once; they share one reading,
  // and a slot asked again for the same helper is that helper resumed.
  const starting = new Map<string, { asked: Set<number>; answers: Promise<string[]> }>();
  const starts = Array.from(
    { length: slots },
    (_, slot): HookCallback =>
      async (input) => {
        if (input.hook_event_name !== "SubagentStart" || input.agent_type === FORK) return {};
        let start = starting.get(input.agent_id);
        if (!start || start.asked.has(slot)) {
          start = {
            asked: new Set(),
            answers: read(input.agent_id).then((text) => helperAnswers(text, slots)),
          };
          starting.set(input.agent_id, start);
        }
        start.asked.add(slot);
        if (start.asked.size === slots) starting.delete(input.agent_id);
        const additionalContext = (await start.answers)[slot];
        return additionalContext === undefined
          ? {}
          : { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext } };
      },
  );
  return { starts, calls: [call] };
}

/** Reads the directions within `waitMs`, else answers the last ones read, else says they are unread. */
function directionsReader(
  directions: NonNullable<NonNullable<SessionSpec["helpers"]>["directions"]>,
  waitMs: number,
): () => Promise<string | undefined> {
  let last: string | undefined = HELPER_DIRECTIONS_UNREAD;
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const asking = new AbortController();
    try {
      last = await Promise.race([
        Promise.resolve().then(() => directions(asking.signal)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("no answer"));
            asking.abort();
          }, waitMs);
        }),
      ]);
    } catch {
      // `last` stands.
    } finally {
      clearTimeout(timer);
    }
    return last;
  };
}
