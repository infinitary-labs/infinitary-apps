import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolObservation } from "@shared/toolCompletion";
import { afterEach, describe, expect, it } from "vitest";
import { SessionCompletionStore } from "../storage/sessionCompletionStore";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { followCompletions } from "./followCompletions";
import type { ModelSession, SessionEvent } from "./session";

const dirs: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function toolPairLines(callId: string): string {
  return `${[
    JSON.stringify({
      type: "message",
      id: `${callId}-a`,
      timestamp: 1000,
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: callId, name: "Read", arguments: { path: "a.ts" } }],
      },
    }),
    JSON.stringify({
      type: "message",
      id: `${callId}-b`,
      timestamp: 1001,
      message: {
        role: "toolResult",
        toolCallId: callId,
        isError: false,
        content: [{ type: "text", text: "ok" }],
      },
    }),
  ].join("\n")}\n`;
}

describe("followCompletions debouncing and async indexing (INFI-64)", () => {
  it("coalesces rapid session events into a debounced scan and flushes on stop", async () => {
    const dir = scratch("infinitary-follow-debounce-");
    const transcript = join(dir, "session.jsonl");
    writeFileSync(transcript, "");

    const listeners = new Set<(event: SessionEvent) => void>();
    let refreshCalls = 0;
    const session = {
      recordPath: (options?: { refresh?: boolean }) => {
        if (options?.refresh) refreshCalls += 1;
        return transcript;
      },
      subscribe: (listener: (event: SessionEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as ModelSession;

    const observed: ToolObservation[] = [];
    const stop = await followCompletions(
      session,
      (event) => {
        if (event.type === "tool_observation") observed.push(event);
      },
      () => 2000,
    );

    try {
      appendFileSync(transcript, toolPairLines("call-1") + toolPairLines("call-2"));
      for (let i = 0; i < 40; i += 1) {
        for (const l of listeners) l({ type: "turn_closed" });
      }
      // Stopping immediately must clear the debounce timer and flush the final scan.
      await stop();
      expect(observed).toHaveLength(2);
      expect(observed.map((o) => o.fact)).toEqual([
        expect.objectContaining({ kind: "completed", callId: "call-1" }),
        expect.objectContaining({ kind: "completed", callId: "call-2" }),
      ]);
      // Initial scan + final flush on stop, not 40 scans.
      expect(refreshCalls).toBeLessThanOrEqual(3);
    } finally {
      await stop();
    }
  });

  it("scopes synchronous=NORMAL to completions.sqlite and batches multi-line scans", async () => {
    const dir = scratch("infinitary-completion-batch-");
    const transcript = join(dir, "session.jsonl");
    const journal = join(dir, "completions.sqlite");
    writeFileSync(transcript, "");

    const store = new SessionCompletionStore(journal, () => 2000);
    try {
      const db = (
        store as unknown as { db: { pragma: (s: string, o?: { simple?: boolean }) => unknown } }
      ).db;
      // SQLite PRAGMA synchronous: 0=OFF, 1=NORMAL, 2=FULL, 3=EXTRA.
      expect(db.pragma("synchronous", { simple: true })).toBe(1);

      store.activate(transcript, 0);
      let payload = "";
      for (let i = 0; i < 20; i += 1) payload += toolPairLines(`batch-${i}`);
      appendFileSync(transcript, payload);

      const delivered: ToolObservation[] = [];
      await store.scanAsync(transcript, (fact) => delivered.push(fact));
      expect(delivered).toHaveLength(20);
      expect(store.work.lines).toBe(40);
      expect(store.work.completions).toBe(20);
    } finally {
      store.close();
    }
  });

  it("mirrors appended transcript bytes asynchronously and preserves diverged copies", async () => {
    const dir = scratch("infinitary-mirror-async-");
    const source = join(dir, "client.jsonl");
    const store = new SessionRecordStore(join(dir, "records"));
    const line1 = '{"type":"user","uuid":"u1"}\n';
    const line2 = '{"type":"assistant","uuid":"u2"}\n';

    expect(await store.mirrorAsync("sess-1", source)).toEqual({ kind: "no-source" });

    writeFileSync(source, line1);
    expect(await store.mirrorAsync("sess-1", source)).toEqual({
      kind: "copied",
      bytes: Buffer.byteLength(line1),
    });

    appendFileSync(source, line2);
    expect(await store.mirrorAsync("sess-1", source)).toEqual({
      kind: "copied",
      bytes: Buffer.byteLength(line1 + line2),
    });
    expect(readFileSync(store.transcriptPath("sess-1"), "utf8")).toBe(line1 + line2);

    writeFileSync(source, '{"type":"user","uuid":"rewritten"}\n');
    expect(await store.mirrorAsync("sess-1", source)).toEqual({ kind: "diverged" });
    expect(readFileSync(store.transcriptPath("sess-1"), "utf8")).toBe(line1 + line2);
  });
});
