import { appendFileSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RecordResponses } from "./hookResponse";

/**
 * docs/hooks.md, "The wire": an after-call hook's `infinitary_response`
 * names the response that asked for the call and numbers it, so a hook that
 * reviews a session every few responses counts each response once, however
 * many calls it asked for, and tells a new response from the ones before a
 * compaction or a record written again, even one of the same size that lost
 * the responses before it.
 */

const SESSION = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";
const CWD = "/work/project";

const USAGE = {
  input: 812,
  output: 64,
  totalTokens: 876,
  cacheRead: 0,
  cacheWrite: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** A Pi session file's first line, as Pi's `SessionManager` writes it. */
const PI_HEADER = `${JSON.stringify({ type: "session", version: 3, id: SESSION, timestamp: "2026-12-28T06:00:00.000Z", cwd: CWD })}\n`;

/** One entry of a Pi session file after its header. */
function piLine(id: string, parentId: string | null, fields: Record<string, unknown>) {
  return `${JSON.stringify({ ...fields, id, parentId, timestamp: "2026-12-28T06:00:00.000Z" })}\n`;
}

const PI_PROMPT = { role: "user", content: "Run the checks.", timestamp: 1_798_437_600_000 };

/** A Pi assistant message asking for one shell call per command, by its call id. */
function piAsks(calls: Record<string, string>) {
  return {
    role: "assistant",
    content: Object.entries(calls).map(([id, command]) => ({
      type: "toolCall",
      id,
      name: "bash",
      arguments: { command },
    })),
    api: "openai-responses",
    provider: "openai-codex",
    model: "gpt-6-astra",
    stopReason: "toolUse",
    timestamp: 1_798_437_600_000,
    usage: USAGE,
  };
}

function piResult(toolCallId: string, text: string) {
  return {
    role: "toolResult",
    toolCallId,
    toolName: "bash",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 1_798_437_600_000,
  };
}

/** One line of a Claude Code transcript, as the client writes it. */
function claudeLine(fields: { uuid: string; parentUuid: string | null } & Record<string, unknown>) {
  return `${JSON.stringify({
    isSidechain: false,
    userType: "external",
    cwd: CWD,
    sessionId: SESSION,
    version: "2.1.90",
    timestamp: "2026-12-28T06:00:00.000Z",
    ...fields,
  })}\n`;
}

/** An assistant line: one content block of the message `id`, as the client writes each block. */
function assistantLine(uuid: string, parentUuid: string, id: string, block: unknown) {
  return claudeLine({
    uuid,
    parentUuid,
    type: "assistant",
    message: {
      id,
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [block],
      stop_reason: null,
      usage: { input_tokens: 812, output_tokens: 64 },
    },
  });
}

function shellUse(id: string, command: string) {
  return { type: "tool_use", id, name: "Bash", input: { command } };
}

function resultLine(uuid: string, parentUuid: string, toolUseId: string, content: string) {
  return claudeLine({
    uuid,
    parentUuid,
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content }] },
  });
}

const PROMPT = claudeLine({
  uuid: "u-prompt",
  parentUuid: null,
  type: "user",
  message: { role: "user", content: "Run the checks." },
});

/** A compaction's summary, as the client writes it after the boundary it follows. */
function summaryLine(parentUuid: string, words: string) {
  return claudeLine({
    uuid: "u-summary",
    parentUuid,
    type: "user",
    isCompactSummary: true,
    message: { role: "user", content: words },
  });
}

/** Two responses, a long test run's then a status check's, each asking for one call. */
const TWO_RESPONSES =
  PROMPT +
  assistantLine("u-a1", "u-prompt", "msg_01A", shellUse("toolu_01", "pnpm test")) +
  resultLine("u-r1", "u-a1", "toolu_01", "test output ".repeat(400)) +
  assistantLine("u-b1", "u-r1", "msg_01B", shellUse("toolu_02", "git status"));

describe("the response a call came in", () => {
  it("numbers a response once however many calls it asked for, and on after a compaction, in Pi's record", async () => {
    const responses = new RecordResponses();
    const path = join(scratchDir("infinitary-hook-response-pi-"), `${SESSION}.jsonl`);
    writeFileSync(
      path,
      PI_HEADER +
        piLine("e1", null, { type: "message", message: PI_PROMPT }) +
        piLine("e2", "e1", {
          type: "message",
          message: piAsks({ "call-1": "echo 1", "call-2": "echo 2" }),
        }) +
        piLine("e3", "e2", { type: "message", message: piResult("call-1", "1") }) +
        piLine("e4", "e3", { type: "message", message: piResult("call-2", "2") }) +
        piLine("e5", "e4", { type: "message", message: piAsks({ "call-3": "echo 3" }) }) +
        piLine("e6", "e5", { type: "message", message: piResult("call-3", "3") }),
    );

    expect(await responses.of(path, "call-1")).toEqual({ id: "e2", index: 1 });
    expect(await responses.of(path, "call-2")).toEqual({ id: "e2", index: 1 });
    expect(await responses.of(path, "call-3")).toEqual({ id: "e5", index: 2 });
    expect(await responses.of(path, "call-4")).toBeUndefined();

    appendFileSync(
      path,
      piLine("e7", "e6", {
        type: "compaction",
        summary: "Ran three checks; all passed.",
        firstKeptEntryId: "e5",
        tokensBefore: 151_204,
      }) + piLine("e8", "e7", { type: "message", message: piAsks({ "call-4": "echo 4" }) }),
    );
    expect(await responses.of(path, "call-4")).toEqual({ id: "e8", index: 3 });
  });

  // docs/hooks.md, "The wire": a hook reads the record no longer than its
  // call runs, even through one line longer than a read step.
  it("stops inside a line longer than a read step once its time is over, and numbers on after it", async () => {
    const path = join(scratchDir("infinitary-hook-response-long-"), `${SESSION}.jsonl`);
    writeFileSync(
      path,
      PI_HEADER +
        piLine("e1", null, { type: "message", message: PI_PROMPT }) +
        piLine("e2", "e1", { type: "message", message: piAsks({ "call-1": "pnpm test" }) }) +
        piLine("e3", "e2", {
          type: "message",
          message: piResult("call-1", "ok\n".repeat(1_000_000)),
        }) +
        piLine("e4", "e3", { type: "message", message: piAsks({ "call-2": "git status" }) }),
    );
    expect(await new RecordResponses().of(path, "call-2")).toEqual({ id: "e4", index: 2 });

    const responses = new RecordResponses();
    let checks = 0;
    // Over from the third check: after one step up to the long line and one into it.
    const overInsideTheLine = () => ++checks > 2;
    expect(await responses.of(path, "call-2", overInsideTheLine)).toBeUndefined();
    expect(await responses.of(path, "call-2")).toEqual({ id: "e4", index: 2 });
  });

  it("keeps a Claude response's number when its calls land in later lines", async () => {
    const responses = new RecordResponses();
    const path = join(scratchDir("infinitary-hook-response-claude-"), `${SESSION}.jsonl`);
    writeFileSync(
      path,
      PROMPT + assistantLine("u-a1", "u-prompt", "msg_01A", { type: "text", text: "Two checks." }),
    );
    expect(await responses.of(path, "toolu_01")).toBeUndefined();

    appendFileSync(
      path,
      assistantLine("u-a2", "u-a1", "msg_01A", shellUse("toolu_01", "echo 1")) +
        assistantLine("u-a3", "u-a2", "msg_01A", shellUse("toolu_02", "echo 2")) +
        resultLine("u-r1", "u-a3", "toolu_01", "1") +
        resultLine("u-r2", "u-r1", "toolu_02", "2") +
        assistantLine("u-b1", "u-r2", "msg_01B", shellUse("toolu_03", "echo 3")),
    );

    expect(await responses.of(path, "toolu_01")).toEqual({ id: "u-a1", index: 1 });
    expect(await responses.of(path, "toolu_02")).toEqual({ id: "u-a1", index: 1 });
    expect(await responses.of(path, "toolu_03")).toEqual({ id: "u-b1", index: 2 });
  });

  it("gives a new Claude response the next number after a compaction", async () => {
    const responses = new RecordResponses();
    const path = join(scratchDir("infinitary-hook-response-compact-"), `${SESSION}.jsonl`);
    writeFileSync(path, TWO_RESPONSES);
    expect(await responses.of(path, "toolu_02")).toEqual({ id: "u-b1", index: 2 });

    appendFileSync(
      path,
      claudeLine({
        uuid: "u-boundary",
        parentUuid: null,
        type: "system",
        subtype: "compact_boundary",
        content: "Conversation compacted",
        compactMetadata: { trigger: "auto", preTokens: 151_204 },
      }) +
        summaryLine("u-boundary", "This session is being continued from a summary.") +
        assistantLine("u-c1", "u-summary", "msg_01C", shellUse("toolu_03", "pnpm lint")),
    );
    expect(await responses.of(path, "toolu_03")).toEqual({ id: "u-c1", index: 3 });
    expect(await responses.of(path, "toolu_01")).toEqual({ id: "u-a1", index: 1 });
  });

  it("numbers a new response written in place over an earlier one, the copy's size and last bytes kept", async () => {
    const responses = new RecordResponses();
    const path = join(scratchDir("infinitary-hook-response-over-"), `${SESSION}.jsonl`);
    writeFileSync(path, TWO_RESPONSES);
    expect(await responses.of(path, "toolu_02")).toEqual({ id: "u-b1", index: 2 });
    const { ino, size, atime, mtimeMs } = statSync(path);

    writeFileSync(
      path,
      PROMPT +
        assistantLine("u-c1", "u-prompt", "msg_01C", shellUse("toolu_03", "pnpm lint")) +
        resultLine("u-r1", "u-c1", "toolu_03", "lint output ".repeat(400)) +
        assistantLine("u-b1", "u-r1", "msg_01B", shellUse("toolu_02", "git status")),
    );
    // A file system dates a change coarsely, a few milliseconds apart on
    // Linux, so the rewrite is dated a second after the read it follows.
    utimesSync(path, atime, new Date(mtimeMs + 1_000));
    expect(statSync(path)).toMatchObject({ ino, size });

    expect(await responses.of(path, "toolu_03")).toEqual({ id: "u-c1", index: 3 });
    expect(await responses.of(path, "toolu_01")).toEqual({ id: "u-a1", index: 1 });
  });

  // The same session's copy, read up to its second response, is written
  // again at its size with only a summary and a new response in place of the
  // responses before.
  it.each([
    {
      how: "as another file",
      newInode: true,
      write: (path: string, text: string) => {
        writeFileSync(`${path}.again`, text);
        renameSync(`${path}.again`, path);
      },
    },
    { how: "in place", newInode: false, write: writeFileSync },
  ])(
    "numbers the new response in a copy written again $how at its size without the responses before it",
    async ({ newInode, write }) => {
      const responses = new RecordResponses();
      const path = join(scratchDir("infinitary-hook-response-again-"), `${SESSION}.jsonl`);
      writeFileSync(path, TWO_RESPONSES);
      expect(await responses.of(path, "toolu_02")).toEqual({ id: "u-b1", index: 2 });
      const { ino, size } = statSync(path);

      const again = (words: string) =>
        PROMPT +
        summaryLine("u-prompt", words) +
        assistantLine("u-c1", "u-summary", "msg_01C", shellUse("toolu_03", "ls"));
      write(path, again("x".repeat(size - Buffer.byteLength(again("")))));
      expect(statSync(path).size).toBe(size);
      expect(statSync(path).ino !== ino).toBe(newInode);

      expect(await responses.of(path, "toolu_03")).toEqual({ id: "u-c1", index: 3 });
      expect(await responses.of(path, "toolu_01")).toEqual({ id: "u-a1", index: 1 });
    },
  );
});
