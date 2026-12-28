import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AntigravityRecord } from "../antigravity/antigravityRecord";
import { RecordResponses } from "./hookResponse";

/**
 * docs/hooks.md, "The wire": an after-call hook's `infinitary_response`
 * names the response that asked for the call and numbers it, so a hook that
 * reviews a session every few responses counts each response once, however
 * many calls it asked for, and tells a new response from the ones before a
 * compaction or a record written again, even one of the same size.
 */

const SESSION = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";
const CWD = "/work/project";

/** The ids of a Pi-shaped record's assistant entries, in the order it holds them. */
function assistantIds(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id?: string; message?: { role?: string } })
    .flatMap((entry) => (entry.message?.role === "assistant" ? [String(entry.id)] : []));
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

describe("the response a call came in", () => {
  it("numbers a response once however many calls it asked for, in Pi's shape", async () => {
    const responses = new RecordResponses();
    const path = join(scratchDir("infinitary-hook-response-pi-"), `${SESSION}.jsonl`);
    const record = new AntigravityRecord(path, SESSION, CWD);
    record.user("Run the checks.");
    record.toolCall("call-1", "run_command", { CommandLine: "echo 1" });
    record.toolCall("call-2", "run_command", { CommandLine: "echo 2" });
    record.toolResult("call-1", "1", false);
    record.toolResult("call-2", "2", false);
    record.text("Both passed. One more.");
    record.toolCall("call-3", "run_command", { CommandLine: "echo 3" });
    record.toolResult("call-3", "3", false);
    const [first, second] = assistantIds(path);

    expect(await responses.of(path, "call-1")).toEqual({ id: first, index: 1 });
    expect(await responses.of(path, "call-2")).toEqual({ id: first, index: 1 });
    expect(await responses.of(path, "call-3")).toEqual({ id: second, index: 2 });
    expect(await responses.of(path, "call-4")).toBeUndefined();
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

  it("gives a new response the next number after a compaction and a copy written again at the same size", async () => {
    const responses = new RecordResponses();
    const dir = scratchDir("infinitary-hook-response-copy-");
    const path = join(dir, `${SESSION}.jsonl`);
    const long = "test output ".repeat(400);
    const before =
      PROMPT +
      assistantLine("u-a1", "u-prompt", "msg_01A", shellUse("toolu_01", "pnpm test")) +
      resultLine("u-r1", "u-a1", "toolu_01", long) +
      assistantLine("u-b1", "u-r1", "msg_01B", shellUse("toolu_02", "git status"));
    const compacted =
      before +
      claudeLine({
        uuid: "u-boundary",
        parentUuid: null,
        type: "system",
        subtype: "compact_boundary",
        content: "Conversation compacted",
        compactMetadata: { trigger: "auto", preTokens: 151_204 },
      }) +
      claudeLine({
        uuid: "u-summary",
        parentUuid: "u-boundary",
        type: "user",
        isCompactSummary: true,
        message: { role: "user", content: "This session is being continued from a summary." },
      }) +
      assistantLine("u-c1", "u-summary", "msg_01C", shellUse("toolu_03", "pnpm lint"));
    writeFileSync(path, compacted);
    expect(await responses.of(path, "toolu_02")).toEqual({ id: "u-b1", index: 2 });
    expect(await responses.of(path, "toolu_03")).toEqual({ id: "u-c1", index: 3 });

    // The copy written again with a result's words cut and a new response
    // after them, at the size the copy had: a reader of its size alone sees no change.
    const newResponse = assistantLine("u-d1", "u-c1", "msg_01D", shellUse("toolu_04", "ls"));
    const cut = (words: string) => compacted.replace(long, words) + newResponse;
    const again = cut("x".repeat(compacted.length - cut("").length));
    expect(Buffer.byteLength(again)).toBe(statSync(path).size);
    writeFileSync(join(dir, "again.jsonl"), again);
    renameSync(join(dir, "again.jsonl"), path);

    expect(await responses.of(path, "toolu_01")).toEqual({ id: "u-a1", index: 1 });
    expect(await responses.of(path, "toolu_03")).toEqual({ id: "u-c1", index: 3 });
    expect(await responses.of(path, "toolu_04")).toEqual({ id: "u-d1", index: 4 });
  });
});
