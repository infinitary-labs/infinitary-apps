import { describe, expect, it } from "vitest";
import { conversationOf } from "../session/tokenFile";
import { openInMemoryDatabase } from "./db";
import { type SessionContractStamp, TaskSessionStore } from "./taskSessionStore";

/**
 * Deterministic PRNG (Mulberry32) so property checks are reproducible across
 * runs with a fixed seed.
 */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)] as T;
}

const TASKS = ["task-a", "task-b", "firstmate"] as const;
const SESSIONS = [
  "/fleet/crewmates/task-a/sessions/s1.jsonl",
  "C:\\Users\\dev\\sessions\\s1.jsonl",
  "s1",
  "/fleet/crewmates/task-b/sessions/s2.jsonl",
  "claude-uuid-99",
] as const;
const PROVIDERS = [null, "openai-codex", "anthropic-claude"] as const;
const MODELS = [null, "gpt-5", "claude-opus-4-6"] as const;
const VERSIONS = ["crew-v1", "crew-v2", "fm-v1"] as const;
const SHAS = ["sha-a", "sha-b", "sha-c"] as const;
const INSTR_SHAS = [null, "instr-1", "instr-2"] as const;

/**
 * Formal verification (property test, seed 2375, 200 cases):
 * For any sequence of stamp recordings on `(task_id, session_id)` with varying
 * `(provider, model, version, prompt_sha, instructions_sha, tools_sha)` and
 * path-shaped or bare session ids, `TaskSessionStore.recordContractStamp`
 * normalizes `session_id` with `conversationOf` (never storing paths) and
 * appends a new row if and only if no previous row exists for that normalized
 * `(task_id, session_id)` or at least one of those six fields differs from the
 * newest row.
 */
describe("TaskSessionStore.recordContractStamp deduplication property", () => {
  it("appends iff the newest stamp for (task_id, conversationOf(session_id)) differs, across 200 seeded sequences", () => {
    const next = prng(2375);
    const db = openInMemoryDatabase();
    const store = new TaskSessionStore(db);
    let totalAppends = 0;
    let totalSkips = 0;

    for (let trial = 0; trial < 200; trial++) {
      db.exec("DELETE FROM session_contract_stamps");
      const latest = new Map<string, Omit<SessionContractStamp, "session_id" | "opened_at">>();
      let expectedCount = 0;
      const steps = 3 + Math.floor(next() * 10);

      for (let step = 0; step < steps; step++) {
        const taskId = pick(next, TASKS);
        const rawSession = pick(next, SESSIONS);
        const stamp: SessionContractStamp = {
          session_id: rawSession,
          provider: pick(next, PROVIDERS),
          model: pick(next, MODELS),
          opened_at: 1_700_000_000_000 + trial * 100 + step,
          version: pick(next, VERSIONS),
          prompt_sha: pick(next, SHAS),
          instructions_sha: pick(next, INSTR_SHAS),
          tools_sha: pick(next, SHAS),
        };
        const normalized = conversationOf(rawSession);
        const key = `${taskId}\0${normalized}`;
        const prev = latest.get(key);
        const shouldAppend =
          prev === undefined ||
          prev.provider !== stamp.provider ||
          prev.model !== stamp.model ||
          prev.version !== stamp.version ||
          prev.prompt_sha !== stamp.prompt_sha ||
          prev.instructions_sha !== stamp.instructions_sha ||
          prev.tools_sha !== stamp.tools_sha;

        const appended = store.recordContractStamp(taskId, stamp);
        expect(appended, `trial ${trial} step ${step}`).toBe(shouldAppend);
        if (shouldAppend) {
          expectedCount += 1;
          totalAppends += 1;
          latest.set(key, {
            provider: stamp.provider,
            model: stamp.model,
            version: stamp.version,
            prompt_sha: stamp.prompt_sha,
            instructions_sha: stamp.instructions_sha,
            tools_sha: stamp.tools_sha,
          });
        } else {
          totalSkips += 1;
        }
      }

      const rows = db.prepare("SELECT session_id FROM session_contract_stamps").all() as {
        session_id: string;
      }[];
      expect(rows).toHaveLength(expectedCount);
      for (const row of rows) {
        expect(row.session_id).not.toContain("/");
        expect(row.session_id).not.toContain("\\");
        expect(row.session_id.endsWith(".jsonl")).toBe(false);
      }
    }

    expect(totalAppends).toBeGreaterThan(0);
    expect(totalSkips).toBeGreaterThan(0);
    db.close();
  });
});
