import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { CALL_LINE_WAIT_MS, ClaudeSessionRecord } from "./claudeSessionRecord";
import { ClaudeTranscriptLookup } from "./claudeTranscript";

/**
 * docs/hooks.md, "The wire": on Claude a hook after a call waits at most
 * `CALL_LINE_WAIT_MS` for the copy to hold the call, and no longer than the
 * call itself. A copy pass the hook waits on can be held up, behind another
 * session's pass or a search for the client's transcript, so the bound
 * holds while the pass is still pending.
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

function stuckRecord(): ClaudeSessionRecord {
  const dir = scratchDir("infinitary-claude-record-");
  return new ClaudeSessionRecord(
    new SessionRecordStore(join(dir, "records")),
    new StuckLookup(join(dir, "claude"), join(dir, "project")),
    { now: () => 0, register: () => () => {} },
    () => {},
  );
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
