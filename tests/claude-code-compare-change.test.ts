import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { comparisonEvaluation, comparisonSchedule } from "../scripts/evals/claudeCodeCompare.ts";
import { ceilingReading } from "../scripts/evals/claudeCodeCompareCeiling.ts";
import {
  RECORDED,
  recordedTrials,
  type Selection,
  scoreChange,
  selectTrial,
  withRecordedPlain,
} from "../scripts/evals/claudeCodeCompareChange.ts";
import { type ComparisonTrial, scoreComparison } from "../scripts/evals/claudeCodeCompareScore.ts";
import { runEvaluation } from "../scripts/evals/runner.ts";
import { hostEnv } from "../src/core/hostEnv.ts";
import { options } from "./helpers/accountEvalRun.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

/**
 * INF-16001's approved plan, part 1: a change proves its effect on tokens and time from a few runs,
 * read against the recorded round, without the whole comparison running again.
 */

const RUN = { clientVersion: "2.1.356", model: "claude-opus-5-5" };
const SEATS = ["firstmate", "infinitary", "plain"] as const;

function pilotPlan(root: string, only?: Selection, inputCeiling = 40_000_000) {
  const patch = join(root, "acceptance.patch");
  writeFileSync(
    patch,
    "diff --git a/handbook-check.sh b/handbook-check.sh\nnew file mode 100644\n--- /dev/null\n+++ b/handbook-check.sh\n@@ -0,0 +1 @@\n+grep -Fx 'Journey stand-ins live beside the journey.' handbook.md\n",
  );
  const words =
    "Add a line to the testing handbook noting that journey stand-ins live beside the journey.";
  return {
    scale: "pilot" as const,
    root: join(root, "cases"),
    inputCeiling,
    client: { executable: process.execPath, version: RUN.clientVersion },
    ...(only ? { only } : {}),
    cases: (["t01", "t02", "t03"] as const).map((id) => ({
      id,
      source: "infinitary" as const,
      language: "typescript" as const,
      size: "small" as const,
      project: "testing-handbook",
      mirror: join(root, "mirror"),
      base: "0".repeat(40),
      install: "true",
      delivery: "queue-pr" as const,
      words,
      goal: words,
      seen: false,
      acceptance: { patch, command: ["/bin/bash", "handbook-check.sh"] },
    })),
  };
}

const some = <T>(all: readonly T[]): T[][] =>
  all.reduce<T[][]>((sets, item) => [...sets, ...sets.map((set) => [...set, item])], [[]]);

describe("a manifest's filters", () => {
  it("keep exactly the named seats, tasks and repeats, for every choice of them, in the round's order", () => {
    const root = scratchDir("compare-filters-");
    const whole = comparisonSchedule(pilotPlan(root)).map(({ id }) => id);
    expect(whole).toHaveLength(18);
    for (const seats of some(SEATS))
      for (const tasks of some(["t01", "t02", "t03"]))
        for (const repeats of some([1, 2])) {
          const only: Selection = {
            ...(seats.length ? { seats } : {}),
            ...(tasks.length ? { tasks } : {}),
            ...(repeats.length ? { repeats } : {}),
          };
          const kept = whole.filter((id) => {
            const [task, repeat, seat] = id.split("-");
            return (
              (!seats.length || seats.some((name) => name === seat)) &&
              (!tasks.length || tasks.some((name) => name === task)) &&
              (!repeats.length || repeats.some((number) => String(number) === repeat))
            );
          });
          const got = comparisonSchedule(pilotPlan(root, only)).map(({ id }) => id);
          expect(got, JSON.stringify(only)).toEqual(kept);
        }
    expect(() => comparisonSchedule(pilotPlan(root, { tasks: ["t04"] }))).toThrow("t04");
    expect(() => comparisonSchedule(pilotPlan(root, { repeats: [3] }))).toThrow("3");
  });

  it("are named on the run sheet beside its computer and a ceiling too low for a web search", async () => {
    const root = scratchDir("compare-filtered-sheet-");
    mkdirSync(join(root, "mirror"));
    const client = join(root, "claude");
    writeFileSync(client, `#!/bin/sh\nprintf '%s (Claude Code)\\n' ${RUN.clientVersion}\n`, {
      mode: 0o755,
    });
    const only: Selection = { seats: ["infinitary"], tasks: ["t02"], repeats: [2] };
    const plan = pilotPlan(root, only, 8_000_000);
    const module = comparisonEvaluation(
      { ...plan, client: { ...plan.client, executable: client } },
      join(root, "comparison.json"),
    );
    if (!module.comparison) throw new Error("Expected a paired module");
    module.comparison.mergedVersion = false;
    const { sheet } = await runEvaluation(
      { ...options(root, "claude"), arm: "commands" },
      { module, clientBase: () => ({ HOME: join(root, "home"), PATH: process.env.PATH }) },
    );
    expect(sheet.cases.map(({ id }) => id)).toEqual(["t02-2-infinitary"]);
    expect(sheet.comparison).toMatchObject({
      only,
      mergedVersion: false,
      computer: { cpu: expect.any(String), cores: expect.any(Number) },
      ceiling: { webSearchReserve: 9_000_000, holdsWebSearch: false },
    });
    expect(sheet.comparison?.ceiling.says).toContain("too low for a web search");
    expect(sheet.comparison?.timing).toContain(sheet.comparison?.computer.cpu);
  });
});

// INF-16001: one web search reserves 9M tokens, which stopped a repeat whose ceiling was 7M.
it("asks a ceiling to hold the scheduled runs' highest recorded input and one 9M web search", () => {
  const rows = [{ task: "t04", seat: "infinitary" as const }];
  const { expected, enough } = ceilingReading(1, rows);
  const recorded = RECORDED.trials
    .filter(({ task, side }) => task === "t04" && side === "infinitary")
    .map(({ builder: [, fresh, read, short, long] }) => fresh! + read! + short! + long!);
  expect(recorded).toContain(expected);
  expect(recorded.every((input) => input <= expected)).toBe(true);
  expect(enough).toBe(expected + 9_000_000);
  expect(ceilingReading(enough, rows).holdsWebSearch).toBe(true);
  expect(ceilingReading(enough - 1, rows).holdsWebSearch).toBe(false);
});

const infinitary = () => recordedTrials().filter(({ side }) => side === "infinitary");

// The verdict's published ratios: 2.82 times plain Claude Code's tokens and 2.95 times its time.
it("gives the verdict's scores from the recorded round, whole or as its filtered Infinitary seats beside the recorded plain runs", () => {
  const filtered = recordedTrials().flatMap(
    (trial) => selectTrial(trial, { seats: ["firstmate", "infinitary"] }) ?? [],
  );
  expect(filtered).toHaveLength(36);
  for (const trials of [recordedTrials(), withRecordedPlain(filtered, RUN)]) {
    const score = scoreComparison(trials);
    expect(score.verdict).toBe("worse");
    expect(score.bothSolvedTasks).toBe(8);
    expect(score.comparison.weightedTokens?.ratio).toBeCloseTo(2.82, 2);
    expect(score.comparison.wallMs?.ratio).toBeCloseTo(2.95, 2);
  }
});

it("reuses the recorded plain runs only for the same client, model and task", () => {
  const [trial] = infinitary();
  if (!trial) throw new Error("Expected a recorded trial");
  expect(() => withRecordedPlain([trial], { ...RUN, clientVersion: "2.1.358" })).toThrow("2.1.358");
  expect(() => withRecordedPlain([trial], { ...RUN, model: "claude-opus-5-6" })).toThrow(
    "claude-opus-5-6",
  );
  const other = { ...trial, identity: "0".repeat(64) };
  expect(() => withRecordedPlain([other], RUN)).toThrow("another version of t01");
  expect(() => scoreChange([other], RUN)).toThrow("Run the version before beside this one");
  // The version before still stands beside it; the recorded round then says nothing.
  const score = scoreChange([other], RUN, [other]);
  expect(score.parts.whole?.change.weightedTokens).toBe(1);
  expect(score.againstPlain).toBe(null);
});

/** One builder-only run: its wall time, requests, then fresh, read, 5m-written, 1h-written and output tokens. */
type BuilderRun = [task: string, wallMs: number, requests: number, ...tokens: number[]];
const builderRun = (repeat: number, [task, wallMs, requests, ...tokens]: BuilderRun) => {
  const [input = 0, cacheRead = 0, cacheWrite5m = 0, cacheWrite1h = 0, output = 0] = tokens;
  const like = infinitary().find((trial) => trial.task === task);
  if (!like) throw new Error(`No recorded ${task}`);
  return {
    ...like,
    repeat,
    seats: ["infinitary"],
    wallMs,
    firstmateMs: 0,
    calls: [
      {
        seat: "builder",
        requests,
        model: RUN.model,
        startedAt: 0,
        endedAt: null,
        toolMs: null,
        summaries: 0,
        commands: [],
        input,
        cacheRead,
        cacheWrite5m,
        cacheWrite1h,
        output,
      },
    ],
  } satisfies ComparisonTrial;
};

// The plan's own runs: its unchanged control, and the arm whose builder proves a change once.
const CONTROL: BuilderRun[] = [
  ["t01", 275_605, 47, 18_718, 2_589_343, 0, 77_000, 23_600],
  ["t04", 317_066, 37, 74, 2_164_876, 0, 76_983, 19_267],
  ["t05", 509_538, 49, 98, 3_371_148, 0, 95_067, 33_733],
  ["t11", 561_380, 66, 132, 4_986_587, 0, 107_456, 35_285],
];
const PROOF_ONCE: BuilderRun[] = [
  ["t01", 297_691, 42, 84, 2_238_197, 0, 69_358, 18_951],
  ["t04", 181_671, 27, 54, 1_279_036, 0, 56_035, 10_863],
  ["t05", 221_532, 30, 60, 1_492_095, 0, 64_795, 15_572],
  ["t11", 445_382, 50, 100, 3_270_611, 0, 92_057, 26_036],
];

describe("a change's score", () => {
  it("reads the plan's proof-once arm as the plan did: 24% less builder time, and says one run a task shows its tokens but not its time", () => {
    const unchanged = [
      ...infinitary().filter(({ task }) => PROOF_ONCE.some(([id]) => id === task)),
      ...CONTROL.map((run) => builderRun(4, run)),
    ];
    const { parts, againstPlain } = scoreChange(
      PROOF_ONCE.map((run) => builderRun(2, run)),
      RUN,
      unchanged,
    );
    expect(Object.keys(parts)).toEqual(["builder"]);
    // 0.755906… and 2.543344… are the plan's own scorer's figures for these runs.
    expect(parts.builder?.change.wallMs).toBeCloseTo(0.755907, 6);
    expect(againstPlain?.after.wallMs).toBeCloseTo(2.543345, 6);
    expect(againstPlain?.measuredApart).toBe(true);
    expect(parts.builder?.beyondSpread).toMatchObject({ weightedTokens: true, wallMs: false });
    expect(parts.builder?.perTask.map(({ after }) => after)).toEqual(
      PROOF_ONCE.map(() => expect.objectContaining({ runs: 1, passed: 1 })),
    );
  });

  // The live check of this score: one version run beside itself read 13% fewer builder tokens in one
  // pair, which three agreeing recorded runs of that task alone had called a change.
  it("never calls one version run beside itself a change", () => {
    const first: BuilderRun = ["t04", 292_651, 38, 76, 2_297_906, 0, 79_563, 19_923];
    const second: BuilderRun = ["t04", 264_914, 33, 66, 1_833_797, 0, 71_429, 17_768];
    const { parts } = scoreChange([builderRun(1, second)], RUN, [builderRun(1, first)]);
    expect(parts.builder?.change.weightedTokens).toBeCloseTo(0.8655, 3);
    expect(parts.builder?.beyondSpread).toEqual({
      weightedTokens: false,
      inputTokens: false,
      calls: false,
      wallMs: false,
    });
  });

  // The same check: a first mate's last request ended before its usage was read, and its trial's
  // builder, read in full, was dropped with it.
  it("keeps a builder's tokens when only the first mate's went unread", () => {
    const [trial] = infinitary();
    if (!trial) throw new Error("Expected a recorded trial");
    const cut = { ...trial, usageComplete: false, builderRead: true };
    const { parts } = scoreChange([cut], RUN, [trial]);
    expect(parts.builder?.change.weightedTokens).toBe(1);
    expect(parts.firstmate?.change.weightedTokens).toBe(null);
    expect(parts.whole?.change.weightedTokens).toBe(null);
  });

  it("takes each task's median first and the geometric mean of the tasks after", () => {
    const at = (task: string, repeat: number, wallMs: number, output: number) =>
      builderRun(repeat, [task, wallMs, 40, 0, 0, 0, 0, output]);
    // Medians: t01 200 s over 400 s, t04 300 s over 100 s, so √(0.5 × 3). A mean of all runs would differ.
    const { parts } = scoreChange(
      [
        at("t01", 1, 200_000, 10_000),
        at("t01", 2, 900_000, 90_000),
        at("t01", 3, 100_000, 5000),
      ].concat(at("t04", 1, 300_000, 30_000)),
      RUN,
      [at("t01", 1, 400_000, 20_000), at("t04", 1, 100_000, 10_000)],
    );
    expect(parts.builder?.change.wallMs).toBeCloseTo(Math.sqrt(1.5), 10);
    expect(parts.builder?.change.weightedTokens).toBeCloseTo(Math.sqrt(1.5), 10);
    expect(parts.builder?.change.calls).toBe(1);
  });

  it("compares tokens but never time between two computers", () => {
    const laptop = { cpu: "Apple M5 Pro", cores: 15, memoryGb: 48 };
    const after = PROOF_ONCE.map((run) => ({ ...builderRun(1, run), computer: laptop }));
    const apart = scoreChange(after, RUN);
    expect(apart.parts.builder?.change.wallMs).toBe(null);
    expect(apart.againstPlain?.after.wallMs).toBe(null);
    expect(apart.parts.builder?.change.weightedTokens).toBeGreaterThan(0);
    expect(apart.notes.join(" ")).toContain("different computers");
    const before = CONTROL.map((run) => ({ ...builderRun(1, run), computer: laptop }));
    expect(scoreChange(after, RUN, before).parts.builder?.change.wallMs).toBeGreaterThan(0);
    const verdict = scoreComparison(
      recordedTrials().map((trial) =>
        trial.side === "infinitary" ? { ...trial, computer: laptop } : trial,
      ),
    );
    expect(verdict.comparison.wallMs).toBe(null);
    expect(verdict.comparison.weightedTokens?.ratio).toBeCloseTo(2.82, 2);
  });
});

// INF-16001: one repeat stopped at the round's limit after a web search reserved 9M tokens, and its
// half-done change was graded as a failed task.
it("scores a run the round's input limit stopped as stopped, never as a failed task", () => {
  const folder = scratchDir("compare-stopped-");
  const write = (name: string, value: unknown) =>
    writeFileSync(join(folder, name), JSON.stringify(value));
  const role = { accountId: "acct_4d1f09c2", model: RUN.model };
  const identity = RECORDED.tasks.t01;
  write("run-sheet.json", {
    version: "19dbacdc60fae1b1ce5e9d0f8f2b8c4c8c1d3a55",
    roles: { builder: role, firstmate: role },
    maximumInputTokens: 7_000_000,
    cases: [{ id: "t01-3-infinitary" }],
    comparison: {
      clientVersion: RUN.clientVersion,
      design: "1b6d4f03544084c0b888f21827b8c5f3627f06f44b0a1e3b284cf5d5a993cdd2",
      expectedPairs: 36,
      computer: RECORDED.computer,
      cases: [{ group: "t01-3-infinitary", seat: "infinitary", identity }],
    },
  });
  write("registry-check.json", { unchanged: true });
  write("comparison-budget.json", { ceiling: 7_000_000, counted: 364_703, invalid: false });
  write("t01-3-infinitary.json", {
    ending: "bounded",
    reason: "round input limit",
    wallMs: 63_856,
    frames: [],
  });
  mkdirSync(join(folder, "t01-3-infinitary"));
  write("t01-3-infinitary/meter.json", {
    requests: [],
    trialMs: 63_856,
    totals: { overBound: 0, reserved: 0, closedBy: "ceiling" },
  });
  write("t01-3-infinitary/grade.json", { acceptance: "fail", reason: "No accepted story" });
  const score = JSON.parse(
    execFileSync(
      process.execPath,
      ["scripts/evals/claude-code-compare-score.ts", "--after", folder],
      { env: hostEnv(), encoding: "utf8" },
    ),
  );
  expect(score.parts).toEqual({});
  expect(score.leftOut).toEqual([
    { task: "t01", repeat: 3, why: "stopped by the round's input limit" },
  ]);
  const stopped = recordedTrials().map((trial) =>
    trial.task === "t01" && trial.side === "infinitary" && trial.repeat === 3
      ? { ...trial, ending: "stopped" as const, acceptance: "not-run" as const }
      : trial,
  );
  const verdict = scoreComparison(stopped);
  expect(verdict.infinitary.runs).toBe(35);
  expect(verdict.stopped).toEqual([{ task: "t01", repeat: 3, side: "infinitary" }]);
  expect(verdict.verdict).toBe("inconclusive");
});
