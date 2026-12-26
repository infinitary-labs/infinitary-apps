import { decode } from "@toon-format/toon";
import { asAppCalls, messageText, type ProviderToolCall } from "./providerRequest";

/**
 * A request as a stand-in model's script reads it: each app call the script
 * made comes back under its tool's own name with the answer its tool gave.
 *
 * A script writes `emit_card` and its arguments; the stand-in sends the
 * command's line (`appCommandLine`) and the command prints its answer shaped
 * for a shell (`src/core/axi/appToolAnswers.ts`). This turns both back, so a
 * journey's script reads facts, never a shape the app is free to change. A line
 * a script writes itself, flags and all, keeps the answer its command printed.
 */
export function asScripted(body: string): string {
  if (!body.trimStart().startsWith("{")) return body;
  const request = JSON.parse(body) as { messages?: WireItem[]; input?: WireItem[] | string };
  const items = request.messages ?? (Array.isArray(request.input) ? request.input : []);
  const made = new Map<string, string>();
  const read = (id: string | undefined, name: string, args: Record<string, unknown>) => {
    const call = scriptedCall({ name, args });
    if (call && id) made.set(id, call.name);
    return call;
  };
  const answered = (id: string | undefined, content: unknown) => {
    const tool = id === undefined ? undefined : made.get(id);
    return tool === undefined ? undefined : answerAsGiven(tool, messageText(content));
  };
  for (const item of items) {
    if (item.type === "function_call") {
      const call = read(item.call_id, item.name ?? "", JSON.parse(item.arguments || "{}"));
      if (call) Object.assign(item, { name: call.name, arguments: JSON.stringify(call.args) });
    }
    if (item.type === "function_call_output")
      item.output = answered(item.call_id, item.output) ?? item.output;
    if (item.role === "tool")
      item.content = answered(item.tool_call_id, item.content) ?? item.content;
    for (const { id, function: fn } of item.tool_calls ?? []) {
      const call = read(id, fn.name, JSON.parse(fn.arguments || "{}"));
      if (call) Object.assign(fn, { name: call.name, arguments: JSON.stringify(call.args) });
    }
    for (const part of Array.isArray(item.content) ? (item.content as WirePart[]) : []) {
      if (part.type === "tool_use") {
        const call = read(part.id, part.name ?? "", part.input ?? {});
        if (call) Object.assign(part, { name: call.name, input: call.args });
      }
      if (part.type === "tool_result")
        part.content = answered(part.tool_use_id, part.content) ?? part.content;
    }
  }
  return made.size > 0 ? JSON.stringify(request) : body;
}

type WirePart = {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
};
type WireItem = {
  type?: string;
  role?: string;
  content?: unknown;
  output?: unknown;
  call_id?: string;
  name?: string;
  arguments?: string;
  tool_call_id?: string;
  tool_calls?: { id?: string; function: { name: string; arguments: string } }[];
};

/** The one app call a line written by `appCommandLine` runs; undefined for any other call. */
function scriptedCall(call: ProviderToolCall): ProviderToolCall | undefined {
  if (!/^\S+ \S+ --input '/.test(String(call.args.command ?? ""))) return undefined;
  const calls = asAppCalls(call);
  return calls.length === 1 && calls[0] !== call ? calls[0] : undefined;
}

type Answer = Record<string, unknown>;

const isAnswer = (value: unknown): value is Answer =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list as its tool gave it: an empty one prints as a line saying so, such as `0 items`. */
const listed = (value: unknown) => (typeof value === "string" && /^0 \w/.test(value) ? [] : value);

/**
 * What a tool answered, read back from what its command printed. Text that is
 * no printed answer, such as a clipped one, stays as it came.
 */
export function answerAsGiven(tool: string, printed: string): string {
  // Pi's shell opens a result with its exit code, Claude's client only a failed one's.
  const text = printed.replace(/^(?:exit|Exit code) \d+\n/, "").trimEnd();
  let answer: unknown;
  try {
    answer = decode(text);
  } catch {
    return printed;
  }
  if (!isAnswer(answer)) return printed;
  const { help: _help, ...given } = answer;
  if (typeof given.error === "string") return given.error;
  if (Object.keys(given).join() === "result")
    return typeof given.result === "string" ? given.result : json(given.result);
  const shape = GIVEN[tool];
  return shape ? shape(given) : json(given);
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

const GIVEN: Record<string, (given: Answer) => string> = {
  integrations: (given) => JSON.stringify(given),
  github_read: ({ count, items, body, ...rest }) => {
    const whole =
      isAnswer(body) && count === 0
        ? Object.fromEntries(Object.entries(body).map(([key, value]) => [key, listed(value)]))
        : body;
    return json({ ...rest, body: items === undefined ? whole : listed(items) });
  },
  github_write: ({ watch, ...rest }) => [json(rest), ...(watch ? [watch] : [])].join("\n\n"),
  check_change: ({ notice, change, change_id, base, note, checks, ...facts }) =>
    [
      ...(notice ? [notice] : []),
      change,
      `facts: ${JSON.stringify({ ...facts, change: { id: change_id ?? null, base: base ?? null }, checks: listed(checks) })}`,
      ...(note ? [note] : []),
    ].join("\n"),
  tasks: ({ shown, total, tasks, next, ...rest }) =>
    tasks === undefined
      ? json({ shown, total, next, ...rest })
      : `${shown} of ${total} matching tasks:\n${json(listed(tasks))}${next ? `\nMore: read with next "${next}" for the next page.` : ""}`,
};
