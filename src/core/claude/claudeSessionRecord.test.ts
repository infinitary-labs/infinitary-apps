import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RecordResponses } from "../hooks/hookResponse";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { SessionStepper } from "../storage/sessionStepper";
import { CALL_LINE_WAIT_MS, ClaudeSessionRecord } from "./claudeSessionRecord";
import { ClaudeTranscriptLookup } from "./claudeTranscript";

/**
 * docs/hooks.md, "The wire": on Claude a hook after a call waits at most
 * `CALL_LINE_WAIT_MS` for the copy to hold the call, and no longer than the
 * call itself. A copy pass the hook waits on can be held up, behind another
 * session's pass or a search for the client's transcript, and a long copy
 * takes many steps to read, so the bound holds while either goes on.
 */

const SESSION = "0c9e8d7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f";

/** A client whose transcript is not where it is expected yet, and whose search never ends. */
class StuckLookup extends ClaudeTranscriptLookup {
  override read(): string | null {
    return null;
  }

  override find(): Promise<string | null> {
    return new Promise(() => {});
  }
}

/** A client whose transcript is nowhere yet, so each copy pass ends at once and leaves the copy as it stands. */
class AbsentLookup extends ClaudeTranscriptLookup {
  override read(): string | null {
    return null;
  }

  override find(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

function recordWith(lookup: typeof ClaudeTranscriptLookup) {
  const dir = scratchDir("infinitary-claude-record-");
  const store = new SessionRecordStore(join(dir, "records"));
  const record = new ClaudeSessionRecord(
    store,
    new lookup(join(dir, "claude"), join(dir, "project")),
    { now: () => 0, register: () => () => {} },
    () => {},
  );
  return { record, store };
}

function stuckRecord(): ClaudeSessionRecord {
  return recordWith(StuckLookup).record;
}

/**
 * A copy of a long session, many steps of reading, whose last response asks
 * for the call `toolu_last`: a run of `calls` test calls, each with `output`.
 */
function longCopy(
  calls = 1_500,
  output = "✓ passes ".repeat(300),
): { record: ClaudeSessionRecord; path: string } {
  const { record, store } = recordWith(AbsentLookup);
  const line = (fields: Record<string, unknown>) =>
    `${JSON.stringify({
      isSidechain: false,
      userType: "external",
      cwd: "/work/project",
      sessionId: SESSION,
      version: "2.1.90",
      timestamp: "2026-12-28T06:00:00.000Z",
      ...fields,
    })}\n`;
  const shell = (at: number, id: string) =>
    line({
      uuid: `u-a${at}`,
      parentUuid: at === 0 ? "u-prompt" : `u-r${at - 1}`,
      type: "assistant",
      message: {
        id: `msg_${at}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "tool_use", id, name: "Bash", input: { command: "pnpm test" } }],
      },
    });
  const lines = [
    line({
      uuid: "u-prompt",
      parentUuid: null,
      type: "user",
      message: { role: "user", content: "Test it." },
    }),
  ];
  for (let at = 0; at < calls; at += 1) {
    lines.push(
      shell(at, `toolu_${at}`),
      line({
        uuid: `u-r${at}`,
        parentUuid: `u-a${at}`,
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: `toolu_${at}`, content: output }],
        },
      }),
    );
  }
  lines.push(shell(calls, "toolu_last"));
  const path = store.transcriptPath(SESSION);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join(""));
  return { record, path };
}

/** Whether `promise` has settled by the time the microtasks queued now have run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  const end = () => {
    done = true;
  };
  void promise.then(end, end);
  await vi.advanceTimersByTimeAsync(0);
  return done;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a hook after a Claude call waits on the copy", () => {
  it("no longer than its wait while the copy pass is still pending", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const record = stuckRecord();
    const wait = record.upToCall(SESSION, "toolu_01", () => true);
    const pass = record.settled();

    await vi.advanceTimersByTimeAsync(CALL_LINE_WAIT_MS - 1);
    expect(await settled(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
    expect(await settled(pass)).toBe(false);
  });

  it("no longer than its call while the copy pass is still pending", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const record = stuckRecord();
    const call = new AbortController();
    const wait = record.upToCall(SESSION, "toolu_01", () => true, call.signal);
    const pass = record.settled();

    expect(await settled(wait)).toBe(false);
    call.abort();
    expect(await settled(wait)).toBe(true);
    expect(await settled(pass)).toBe(false);
  });
});

describe("a hook after a Claude call reads the copy", () => {
  it.each([
    { end: "its wait", ends: () => vi.advanceTimersByTime(CALL_LINE_WAIT_MS) },
    { end: "its call", ends: (call: AbortController) => call.abort() },
  ])("no longer than $end once the copy pass is done and the read goes on", async ({ ends }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { record, path } = longCopy();
    expect(await new RecordResponses().of(path, "toolu_last")).toEqual({
      id: "u-a1500",
      index: 1_501,
    });
    const call = new AbortController();
    const step = vi.spyOn(SessionStepper.prototype, "next");
    const wait = record.upToCall(SESSION, "toolu_last", () => true, call.signal);
    while (step.mock.calls.length === 0) await new Promise((next) => setImmediate(next));

    ends(call);
    expect(await wait).toBeUndefined();
  });

  it("no longer than its wait when it runs out as a step reaches the end of a line longer than a step", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { record, path } = longCopy(1, "✓ passes ".repeat(300_000));
    expect(await new RecordResponses().of(path, "toolu_last")).toEqual({ id: "u-a1", index: 2 });
    const next = SessionStepper.prototype.next;
    // The wait runs out as a step asks whether it is over, which a step asks
    // once it has found where a long line ends and before it reads it whole.
    vi.spyOn(SessionStepper.prototype, "next").mockImplementation(function (
      this: SessionStepper,
      max,
      over,
    ) {
      return next.call(this, max, () => {
        vi.advanceTimersByTime(CALL_LINE_WAIT_MS);
        return over?.() ?? false;
      });
    });

    const wait = record.upToCall(SESSION, "toolu_last", () => true, new AbortController().signal);
    expect(await wait).toBeUndefined();
  });
});
