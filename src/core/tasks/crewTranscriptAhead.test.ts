import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ActionReviewModels } from "../decisions/actionReview";
import { actionGateAtHome } from "../policy/actionGateAtHome";
import { gateAction } from "../policy/actionKinds";
import type { TaskRecord } from "../storage/taskRecords";
import { seedProject } from "../workspace/seedProject";
import { CrewTranscripts, transcriptLineSteps, transcriptLines } from "./crewTranscript";
import type { startHomeCrewRecords } from "./homeCrewRecords";
import { TaskProtocol } from "./taskProtocol";
import { TaskService } from "./taskService";

/**
 * A long session read for the Crewmate tab or the action gate's reviewer is
 * taken in a slice at a time before its transcript is built, so no one turn
 * of the main thread parses it whole: a turn held for seconds lets a hook's
 * time limit run out on a hook that already ended (#3114).
 */

const SESSION = "5a1d2c3e-0f00-4bcd-8e11-2a6f0c9d7b10";
const WORKTREE = "/work/theme-toggle";
const T0 = Date.parse("2026-10-09T10:00:00.000Z");
const iso = (step: number) => new Date(T0 + step * 1000).toISOString();

/** A Claude session of about `mb` megabytes: a prompt, then text and command calls with results. */
function longSession(mb: number): string {
  const lines: string[] = [
    JSON.stringify({
      type: "user",
      sessionId: SESSION,
      uuid: "u0",
      timestamp: iso(0),
      message: { role: "user", content: "Goal: add a Theme toggle to Settings." },
    }),
  ];
  let bytes = 0;
  for (let n = 1; bytes < mb * 1024 * 1024; n++) {
    const said = JSON.stringify({
      type: "assistant",
      sessionId: SESSION,
      isSidechain: false,
      uuid: `a${n}`,
      timestamp: iso(n),
      message: {
        id: `m${n}`,
        role: "assistant",
        content: [
          { type: "text", text: `Step ${n}: reading the next file.` },
          { type: "tool_use", id: `toolu_${n}`, name: "Bash", input: { command: `cat f${n}.ts` } },
        ],
      },
    });
    const answered = JSON.stringify({
      type: "user",
      sessionId: SESSION,
      uuid: `r${n}`,
      timestamp: iso(n),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: `toolu_${n}`,
            content: "export const value = 1;\n".repeat(40),
            is_error: false,
          },
        ],
      },
    });
    lines.push(said, answered);
    bytes += said.length + answered.length + 2;
  }
  return `${lines.join("\n")}\n`;
}

/**
 * How many times the event loop turned while `run` was under way, and before
 * `transcripts` first built a transcript in it.
 */
async function turnsDuring<T>(
  transcripts: CrewTranscripts,
  run: () => Promise<T>,
): Promise<{ value: T; beforeBuild: number | undefined }> {
  let turns = 0;
  let beforeBuild: number | undefined;
  let on = true;
  const beat = () => {
    if (!on) return;
    turns++;
    setImmediate(beat);
  };
  const of = transcripts.of.bind(transcripts);
  const spy = vi.spyOn(transcripts, "of").mockImplementation((...args) => {
    beforeBuild ??= turns;
    return of(...args);
  });
  setImmediate(beat);
  try {
    return { value: await run(), beforeBuild };
  } finally {
    on = false;
    spy.mockRestore();
  }
}

function setup() {
  const root = scratchDir("infinitary-crew-transcript-ahead-");
  const dirOf = (taskId: string) => join(root, taskId, "sessions");
  mkdirSync(dirOf("t1"), { recursive: true });
  // About ten of the read ahead's half-megabyte slices.
  writeFileSync(join(dirOf("t1"), `${SESSION}.jsonl`), longSession(5));
  const transcripts = new CrewTranscripts({ recordDirOf: dirOf });
  const db = freshDatabase();
  seedProject(db, { id: "r1", name: "theme", path: WORKTREE, delivery: "direct-pr", addedAt: 1 });
  const tasks = new TaskService({ db, repos: { get: () => undefined }, now: () => T0 });
  tasks.create({ id: "t1", title: "Theme toggle", prompt: "p", repoId: "r1", status: "active" });
  return { root, dirOf, transcripts, tasks };
}

/** Reads sixteen other tasks' small sessions, so the reader lets go of the long one's follower. */
function readOthers(transcripts: CrewTranscripts, dirOf: (taskId: string) => string): void {
  for (let i = 0; i < 16; i++) {
    const id = `other${i}`;
    mkdirSync(dirOf(id), { recursive: true });
    writeFileSync(join(dirOf(id), `${SESSION}.jsonl`), longSession(0));
    transcripts.of({ id, worktreeDir: WORKTREE } as TaskRecord, [], false);
  }
}

describe("a long session read a slice at a time", () => {
  it("lets the event loop turn while the Crewmate tab reads it, first and after its follower was let go", async () => {
    const { dirOf, transcripts, tasks } = setup();
    const protocol = new TaskProtocol({
      tasks,
      repos: { get: () => undefined },
      cards: { listOpen: () => [], snapshot: () => [] },
      broadcastEvent: () => {},
      emit: () => {},
      now: () => T0,
      coalesceMs: 0,
      transcript: transcripts,
    });
    const first = await turnsDuring(transcripts, () => protocol.crewmateReadAhead("t1"));
    expect(first.beforeBuild).toBeGreaterThanOrEqual(8);
    const whole = first.value;
    expect("lines" in whole && whole.lines.length).toBeGreaterThan(1000);
    // The same transcript a read on one turn answers.
    const fresh = new CrewTranscripts({ recordDirOf: dirOf });
    const once = fresh.of(tasks.get("t1") as TaskRecord, tasks.timeline("t1"), false);
    expect("lines" in whole && whole.lines).toEqual(once.lines);

    expect(await protocol.crewmateReadAhead("t1", whole.revision)).toMatchObject({
      unchanged: true,
    });

    readOthers(transcripts, dirOf);
    const again = await turnsDuring(transcripts, () => protocol.crewmateReadAhead("t1"));
    expect(again.beforeBuild).toBeGreaterThanOrEqual(8);
    expect("lines" in again.value && again.value.lines).toEqual(once.lines);
    protocol.dispose();
  });

  it("lets the event loop turn while the action gate's reviewer reads it", async () => {
    const { transcripts, tasks } = setup();
    const recent: string[] = [];
    const models: ActionReviewModels = {
      allowsUse: () => true,
      decide: async (_caller, state) => {
        recent.push(String((state.facts as Record<string, unknown>).recent_work));
        return { review: { value: "allow", outcome: "answered", version: "ar1-x", source: "m/1" } };
      },
    };
    const gate = actionGateAtHome(
      tasks,
      () => ({ mode: "auto" }),
      { crewTranscripts: transcripts } as ReturnType<typeof startHomeCrewRecords>,
      models,
    );
    const push = gateAction("claude", "Bash", { command: "git push origin HEAD" }, undefined);
    const decided = await turnsDuring(transcripts, () => gate.decide("t1", "local", push));
    expect(decided.value).toMatchObject({ run: true, step: "reviewer" });
    expect(decided.beforeBuild).toBeGreaterThanOrEqual(8);
    expect(recent[0]).toContain("Step ");
  });

  it("builds a long session's lines in steps that answer the same lines as one build", () => {
    const { transcripts } = setup();
    const record = { id: "t1", worktreeDir: WORKTREE } as TaskRecord;
    const [session] = transcripts.sessions(record);
    const entries = session?.read().entries ?? [];
    expect(entries.length).toBeGreaterThan(2000);
    const read = [{ file: `${SESSION}.jsonl`, entries }];
    const steps = transcriptLineSteps(read, WORKTREE, [], [], false);
    let paused = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) paused++;
    expect(paused).toBe(Math.floor((entries.length - 1) / 256));
    expect(step.value).toEqual(transcriptLines(read, WORKTREE, [], [], false));
  });
});
