import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { frameServedInput, typedWords } from "@shared/servedFrame";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type ScriptedAttachment,
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { seatSpec } from "../../../tests/helpers/seatSession";
import type { SessionEvent } from "../session/session";
import { sha256 } from "./claudeSessionRecord";
import { encodeClaudeProjectDir } from "./claudeTranscript";

/**
 * The rules `claudeLeftCopy.lean` proves of its states, held here to the session that ships, in
 * every order up to the bound: once a late turn's cut copy is left, nothing its client says is
 * told, every message goes on exactly once, and the turn ends whether or not that client ever
 * says it is idle. A turn that had already failed keeps the failure it told, and stays on record
 * in the copy, which alone read its messages.
 */

afterEach(scriptedRecordsFlushed);

// 430 turns, each with a real cut of a transcript on disk: about 40 ms a turn on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

const MODEL = "claude-opus-5-5";
const PROMPT = "An hour on.";
const SECOND = "And the pier lights?";
const THIRD = "And the tide table?";

const state = (value: "running" | "idle") => ({
  type: "system",
  subtype: "session_state_changed",
  state: value,
});
const says = (text: string) => [
  {
    type: "stream_event",
    event: { type: "message_start", message: { model: MODEL, usage: { input_tokens: 10 } } },
  },
  {
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text } },
  },
];
const failed = (error: string, status: number) => ({
  type: "result",
  subtype: "success",
  is_error: true,
  result: error,
  api_error_status: status,
  total_cost_usd: 0,
  modelUsage: {},
});
const REFUSED = failed("API Error: 400 refused", 400);
const OUTAGE = failed("API Error: 529 Overloaded", 529);
const LIMIT = "Request timed out after 300 seconds";
const INTERRUPTED = {
  type: "result",
  subtype: "error_during_execution",
  is_error: true,
  errors: ["[ede_diagnostic] result_type=user stop_reason=null"],
  total_cost_usd: 0,
  modelUsage: {},
};
const DONE = { type: "result", subtype: "success", is_error: false, result: "Said." };

/** What a client can still say of the message it holds, once its copy was refused. */
const LAST_WORDS: Record<string, unknown[]> = {
  running: [state("running")],
  answers: says("Said in the copy."),
  calls: [
    {
      type: "assistant",
      message: {
        model: MODEL,
        content: [
          { type: "tool_use", id: "toolu_copy", name: "mcp__infinitary__tasks", input: {} },
        ],
      },
    },
  ],
  done: [DONE],
  refused: [REFUSED],
  idle: [state("idle")],
};
const LONGEST = 2;
const names = Object.keys(LAST_WORDS);
const sequences = Array.from({ length: LONGEST }).reduce<string[][]>(
  (all) => [
    ...all,
    ...all
      .filter((s) => s.length === all.at(-1)?.length)
      .flatMap((s) => names.map((n) => [...s, n])),
  ],
  [[]],
);

/** Eight turns whose served contexts a cut takes enough off. */
function transcript(cwd: string, sessionId: string): string {
  return Array.from({ length: 8 }, (_, turn) => {
    const { text } = frameServedInput([
      {
        kind: "context",
        body: `[fm-op] context (not the user)\nstate ${turn}\n${"crew row ".repeat(2_000)}`,
      },
      { kind: "user", origin: "captain", body: `[user]\n${typedWords(`Turn ${turn}.`)}` },
    ]);
    const entry = (type: string, uuid: string, message: unknown) =>
      JSON.stringify({
        type,
        uuid,
        sessionId,
        cwd,
        timestamp: new Date(0).toISOString(),
        message,
      });
    return [
      entry("user", `u${turn}`, { role: "user", content: text }),
      entry("assistant", `a${turn}`, {
        role: "assistant",
        model: MODEL,
        content: [{ type: "text", text: "Said." }],
      }),
    ].join("\n");
  })
    .join("\n")
    .concat("\n");
}

type Before =
  | "nothing"
  | "an outage in this turn"
  | "a time limit in this turn"
  | "an outage in an earlier turn";
type When = "already buffered" | "after the app moved on";

async function world() {
  const configDir = scratchDir("claude-left-copy-");
  const cwd = scratchDir("claude-left-copy-home-");
  const project = join(configDir, "projects", encodeClaudeProjectDir(cwd));
  mkdirSync(project, { recursive: true });
  let onInput: (client: ScriptedAttachment) => void = () => {};
  const scripted = scriptedClaudeQuery({
    onInput: () => onInput(scripted.harness()),
    // A real client runs on past the end of its input until it has done what it holds.
    ignoresEndOfInput: true,
  });
  const factory = scriptedClaudeFactory({ configDir, query: scripted.factory, log: () => {} });
  const spec = seatSpec({
    cwd,
    sessionsDir: scratchDir("claude-left-copy-record-"),
    binding: { backend: "claude", accountId: "dummy" },
    model: { provider: "anthropic-claude", id: MODEL },
    tools: [],
  });
  return {
    /** A session whose client has written eight turns, which a cut reads. */
    open: async () => {
      const session = await factory.open(spec);
      const { sessionId } = session;
      writeFileSync(join(project, `${sessionId}.jsonl`), transcript(cwd, sessionId));
      return session;
    },
    attachments: scripted.attachments,
    hears: (listener: typeof onInput) => {
      onInput = listener;
    },
  };
}

const textOf = (client: ScriptedAttachment | undefined) =>
  client?.inputs.map((message) => String(message.message.content)) ?? [];
const took = (client: ScriptedAttachment, at: number) => ({
  type: "user",
  isReplay: true,
  uuid: client.inputs[at]?.uuid,
  message: client.inputs[at]?.message,
});

/** One late turn whose copy is refused with a second message waiting, and what its owner heard. */
async function refusedTurn(
  w: Awaited<ReturnType<typeof world>>,
  before: Before,
  words: string[],
  when: When,
  third: boolean,
) {
  const session = await w.open();
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  w.attachments.length = 0;
  w.hears(() => {});
  expect(await session.cutForLateTurn?.()).toBe(true);
  const copy = session.recordPath();
  if (before === "an outage in an earlier turn") {
    w.hears((client) => {
      for (const message of [state("running"), took(client, 0), OUTAGE, state("idle")])
        client.emit(message);
    });
    await session.prompt("Earlier.");
    w.hears(() => {});
  }
  events.length = 0;
  let settled = false;
  const turn = session.prompt(PROMPT).finally(() => {
    settled = true;
  });
  const at = before === "an outage in an earlier turn" ? 1 : 0;
  await vi.waitFor(() => expect(w.attachments[0]?.inputs).toHaveLength(at + 1), { interval: 1 });
  const old = w.attachments[0] as ScriptedAttachment;
  await session.steer(SECOND);
  await vi.waitFor(() => expect(old.inputs).toHaveLength(at + 2), { interval: 1 });
  const expected = [PROMPT, SECOND, ...(third ? [THIRD] : [])];
  w.hears((client) => {
    if (client === old || client.inputs.length < expected.length) return;
    client.emit(state("running"));
    for (const index of expected.keys()) client.emit(took(client, index));
    for (const message of [...says("Said whole."), DONE, state("idle")]) client.emit(message);
  });
  const last = words.flatMap((name) => LAST_WORDS[name] ?? []);
  old.emit(state("running"));
  old.emit(took(old, at));
  if (before === "an outage in this turn") old.emit(OUTAGE);
  if (before === "a time limit in this turn") {
    await session.abort(LIMIT);
    old.emit(INTERRUPTED);
  }
  old.emit(REFUSED);
  if (when === "already buffered") for (const message of last) old.emit(message);
  await vi.waitFor(() => expect(events.some((event) => event.type === "late_cut")).toBe(true), {
    interval: 1,
  });
  if (third) await session.steer(THIRD);
  if (when === "after the app moved on") for (const message of last) old.emit(message);
  const stopped = old.closed();
  // A turn that waits on the old client's idle message stays open here.
  if (before !== "nothing")
    await vi.waitFor(() => expect(settled, "the turn ended").toBe(true), {
      interval: 1,
      timeout: 200,
    });
  old.end();
  await turn;
  const served = session.servedState();
  for (const client of w.attachments) client.end();
  const undelivered = session.takeUndeliveredSteers();
  session.dispose();
  await session.closed();
  return {
    events,
    stopped,
    undelivered,
    readInCopy: served?.sessionFile === copy,
    readWords: [served?.prompt, ...(served?.steers ?? [])].map((message) => message?.textSha256),
    whole: textOf(w.attachments[1]),
    clients: w.attachments.length,
  };
}

const told = (events: SessionEvent[]) => ({
  failures: events.flatMap((event) => (event.type === "turn_failed" ? [event.error] : [])),
  answers: events.flatMap((event) => (event.type === "assistant_delta" ? [event.text] : [])),
  calls: events.filter((event) => event.type === "tool_start").length,
  cut: events.filter((event) => event.type === "late_cut"),
});

const whens: When[] = ["already buffered", "after the app moved on"];

it("sends every message whole once and tells nothing the refused copy's client still says", async () => {
  const w = await world();
  for (const words of sequences)
    for (const when of whens)
      for (const third of [false, true]) {
        const result = await refusedTurn(w, "nothing", words, when, third);
        const name = `${words.join(", ") || "no words"}, ${when}${third ? ", a third message" : ""}`;
        expect(told(result.events), name).toEqual({
          failures: [],
          answers: ["Said whole."],
          calls: 0,
          cut: [{ type: "late_cut", outcome: "refused" }],
        });
        expect(result.whole, name).toEqual([PROMPT, SECOND, ...(third ? [THIRD] : [])]);
        expect(result.undelivered, name).toEqual([]);
        expect(result.stopped, name).toBe(true);
        expect(result.readInCopy, name).toBe(false);
        expect(result.readWords, name).toEqual(result.whole.map(sha256));
      }
});

it.each<[Before, string[]]>([
  ["an outage in this turn", [OUTAGE.result]],
  ["a time limit in this turn", [LIMIT]],
  ["an outage in an earlier turn", [REFUSED.result]],
])(
  "ends the turn at once after %s, with the failure it told, and leaves both messages to its owner",
  async (before, failures) => {
    const w = await world();
    for (const words of sequences)
      for (const when of whens) {
        const result = await refusedTurn(w, before, words, when, false);
        const name = `${words.join(", ") || "no words"}, ${when}`;
        expect(told(result.events), name).toEqual({
          failures,
          answers: [],
          calls: 0,
          cut: [{ type: "late_cut", outcome: "refused", inputLost: true }],
        });
        // The session sent neither again itself: its owner serves a failed turn's messages once.
        expect(result.clients, name).toBe(1);
        expect(result.undelivered, name).toEqual([SECOND]);
        expect(result.stopped, name).toBe(true);
        expect(result.readInCopy, name).toBe(true);
        expect(result.readWords, name).toEqual([sha256(PROMPT)]);
      }
  },
);
