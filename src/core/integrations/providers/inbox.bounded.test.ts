import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { INFINITARY_COMMAND } from "../commandWords";
import { INBOX_ID, Inbox } from "./inbox";

/**
 * Issue #3219 bounded check: once the inbox records a note with a request ID,
 * every later note with that same request ID answers duplicate with the
 * original event ID and first-recorded time without recording a second entry
 * across pauses, restarts and deletions, and after deletion no note text,
 * source or plaintext request ID remains on disk.
 *
 * Exhaustively runs every length-4 sequence over 5 operations (5^4 = 625
 * sequences) against the real `Inbox` class on disk and checks the rule after
 * every step against an independent reference map.
 *
 * Rationale for bounded check over an abstract spec check: a standalone model
 * checker would abstract away JSONL parsing, SHA-256 hashing, `AppendLog` sync
 * and `0o600` file-mode checks; length 4 over all 5 operation kinds covers
 * every reachable ordering (duplicate before/after delete, across two deletes,
 * interleaved plain notes, and pause/restart) directly on the real `Inbox` code.
 */

const BIN_DIR = resolve(__dirname, "../../../../resources/axi-bin");
const STEPS = ["noteA", "noteB", "notePlain", "deleteReopen", "pauseRestart"] as const;
type Step = (typeof STEPS)[number];

const SECRETS = [
  "body-alpha-secret",
  "body-beta-secret",
  "body-plain-secret",
  "src-alpha",
  "src-beta",
  "src-plain",
  "req-alpha",
  "req-beta",
] as const;

function sequences(length: number): Step[][] {
  return length === 0
    ? [[]]
    : sequences(length - 1).flatMap((seq) => STEPS.map((step) => [...seq, step]));
}

describe("inbox request-id retention bounded check", () => {
  it("holds across all 625 length-4 sequences of notes, deletes, pauses and restarts", () => {
    const all = sequences(4);
    expect(all).toHaveLength(625);

    const workspace = scratchDir("infinitary-inbox-bounded-");
    let index = 0;

    for (const seq of all) {
      index += 1;
      const root = join(workspace, `case-${index}`);
      const dir = join(root, "integrations", INBOX_ID);
      const ledgerPath = join(dirname(dir), `${INBOX_ID}-request-ids.jsonl`);
      let clock = Date.UTC(2026, 11, 29, 12, 0, 0);
      let paused = false;

      const makeInbox = () => {
        const instance = new Inbox({
          dir,
          dataDir: root,
          command: join(BIN_DIR, INFINITARY_COMMAND),
          defaultDataDir: join(root, "elsewhere"),
          linkDir: join(root, "bin"),
          now: () => clock,
        });
        instance.pausedThrough(() => paused);
        return instance;
      };

      let inbox = makeInbox();
      inbox.turnOn();

      // Independent reference state: accepted request IDs -> original { event, at }, and live receipts count.
      const seen = new Map<string, { event: string; at: string }>();
      let liveCount = 0;

      const send = (text: string, source: string, requestId?: string) => {
        clock += 1_000;
        const expectedAt = new Date(clock).toISOString();
        const receipt = inbox.door.note({
          text,
          source,
          ...(requestId !== undefined ? { requestId } : {}),
        });
        const prior = requestId !== undefined ? seen.get(requestId) : undefined;
        if (prior) {
          expect(receipt, seq.join(" -> ")).toEqual({
            event: prior.event,
            recorded: false,
            duplicate: true,
            at: prior.at,
            listening: 0,
          });
        } else {
          expect(receipt.recorded, seq.join(" -> ")).toBe(true);
          expect(receipt.duplicate, seq.join(" -> ")).toBeUndefined();
          expect(receipt.at, seq.join(" -> ")).toBe(expectedAt);
          liveCount += 1;
          if (requestId !== undefined)
            seen.set(requestId, { event: receipt.event, at: receipt.at });
        }
        expect(inbox.door.receipts(0).receipts, seq.join(" -> ")).toHaveLength(liveCount);
      };

      for (const step of seq) {
        if (step === "noteA") {
          send("body-alpha-secret", "src-alpha", "req-alpha");
        } else if (step === "noteB") {
          send("body-beta-secret", "src-beta", "req-beta");
        } else if (step === "notePlain") {
          send("body-plain-secret", "src-plain");
        } else if (step === "deleteReopen") {
          inbox.delete();
          liveCount = 0;
          expect(existsSync(dir), seq.join(" -> ")).toBe(false);
          expect(inbox.kept, seq.join(" -> ")).toBe(false);
          expect(() =>
            inbox.door.note({ text: "While deleted", requestId: "req-alpha" }),
          ).toThrow();
          if (seen.size === 0) {
            expect(existsSync(ledgerPath), seq.join(" -> ")).toBe(false);
          } else {
            expect(existsSync(ledgerPath), seq.join(" -> ")).toBe(true);
            expect(statSync(ledgerPath).mode & 0o777, seq.join(" -> ")).toBe(0o600);
            const raw = readFileSync(ledgerPath, "utf8");
            for (const secret of SECRETS) {
              expect(raw, `${seq.join(" -> ")} leaked ${secret}`).not.toContain(secret);
            }
            const entries = raw
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line) as { sha256: string; id: string; at: number });
            expect(entries, seq.join(" -> ")).toHaveLength(seen.size);
          }
          inbox.turnOn();
        } else if (step === "pauseRestart") {
          paused = true;
          expect(() => inbox.door.note({ text: "While paused", requestId: "req-alpha" })).toThrow();
          paused = false;
          inbox = makeInbox();
        }
      }

      rmSync(root, { recursive: true, force: true });
    }
  });
});
