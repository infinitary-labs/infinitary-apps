import type { DeviceSystem } from "@shared/devices";
import { PLACEMENT_DEMANDS, type PlacementRejection } from "@shared/placement";
import type { ResourceMemory } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { memoryUsedBytes } from "../placed/memoryUsed";
import {
  evaluatePlacement,
  type PlacementCandidate,
  type PlacementDecision,
  resolvePlacementRequirements,
} from "./placementEngine";

/**
 * Outside issue #929: on 16 GiB and 24 GB Macs no task started while macOS
 * showed warning memory pressure, though macOS warns when it starts
 * compressing memory, not when nothing more can run.
 *
 * The rule, for every case below: a Mac refused only for memory takes a
 * start while macOS reads normal or warning there, no crewmate's turn runs
 * there and no start is set aside there, so at most one start without room
 * is under way on a physical computer at a time. At critical, with no level
 * read, and on Windows and Linux, nothing starts without room. Wherever a
 * computer has room, the choice is the one made before the rule.
 *
 * A bounded check: every pair of the computer states below, with every
 * combination of crewmates at work, a start set aside, the better model's
 * computer, one shared physical computer or two, and two sizes of task. The
 * expected choice is worked out here from each state's room, typed by hand.
 */

const HOME = "a".repeat(64);
const MINI = "b".repeat(64);

/** Real readings: a 48 GiB MacBook Pro and a 64 GiB Mac mini (twice) at warning, a 24 GiB Mac at normal. */
const WARNING_IDLE = {
  totalBytes: 51_539_607_552,
  swapUsedBytes: 10_867_507_200,
  freeBytes: 1_129_660_416,
  purgeableBytes: 32_768,
  fileBackedBytes: 10_819_354_624,
  inactiveBytes: 8_612_773_888,
  speculativeBytes: 27_295_744,
  memoryPressure: "warning",
} satisfies ResourceMemory;
const WARNING_BUSY = {
  totalBytes: 68_719_476_736,
  swapUsedBytes: 7_143_161_856,
  freeBytes: 104_054_784,
  purgeableBytes: 0,
  fileBackedBytes: 9_554_575_360,
  inactiveBytes: 15_940_517_888,
  speculativeBytes: 22_282_240,
  memoryPressure: "warning",
} satisfies ResourceMemory;
const WARNING_IDLER = {
  totalBytes: 68_719_476_736,
  swapUsedBytes: 2_310_337_987,
  freeBytes: 5_714_755_584,
  purgeableBytes: 115_458_048,
  fileBackedBytes: 6_932_922_368,
  inactiveBytes: 13_208_223_744,
  speculativeBytes: 51_281_920,
  memoryPressure: "warning",
} satisfies ResourceMemory;
const NORMAL = {
  totalBytes: 25_769_803_776,
  swapUsedBytes: 2_268_006_973,
  freeBytes: 71_958_528,
  purgeableBytes: 64_077_824,
  fileBackedBytes: 2_823_258_112,
  inactiveBytes: 4_542_005_248,
  speculativeBytes: 268_206_080,
  memoryPressure: "normal",
} satisfies ResourceMemory;
const { memoryPressure: _level, ...NO_LEVEL } = NORMAL;
/** A fresh Windows 11 PC's memory, as its check logged it (`automaticPlacement.test.ts`). */
const WINDOWS = {
  totalBytes: 8_387_520 * 1024,
  freeBytes: 3_091_496 * 1024,
  availableBytes: 3_091_496 * 1024,
} satisfies ResourceMemory;

type State = {
  system: DeviceSystem;
  memory: ResourceMemory;
  cpu: { logicalCpus: number; idleFraction: number };
  /** Spare processors and GiB for new work, worked out by hand from the reading. */
  room: { cpu: number; gib: number };
  /** macOS says normal or warning. */
  belowCritical: boolean;
};

/*
 * Room by hand: four fifths of the idle processors; installed memory less
 * what is used and a tenth of it kept back, with all of it used from warning up.
 */
const IDLE = { logicalCpus: 15, idleFraction: 0.661_932_802_216_834 };
const STATES = {
  "warning, idle": {
    system: "macos",
    memory: WARNING_IDLE,
    cpu: IDLE,
    room: { cpu: 7.94, gib: 0 },
    belowCritical: true,
  },
  "warning, more idle": {
    system: "macos",
    memory: WARNING_IDLER,
    cpu: { logicalCpus: 14, idleFraction: 0.89 },
    room: { cpu: 9.97, gib: 0 },
    belowCritical: true,
  },
  "warning, no spare processor": {
    system: "macos",
    memory: WARNING_BUSY,
    cpu: { logicalCpus: 14, idleFraction: 0.003_209_700_427_960_057 },
    room: { cpu: 0.04, gib: 0 },
    belowCritical: true,
  },
  // The record holds no critical reading: real pages, with the level stood in.
  critical: {
    system: "macos",
    memory: { ...WARNING_IDLE, memoryPressure: "critical" },
    cpu: IDLE,
    room: { cpu: 7.94, gib: 0 },
    belowCritical: false,
  },
  "normal, room for a standard task": {
    system: "macos",
    memory: NORMAL,
    cpu: { logicalCpus: 10, idleFraction: 0.68 },
    room: { cpu: 5.44, gib: 2.147 },
    belowCritical: true,
  },
  "no level read": {
    system: "macos",
    memory: NO_LEVEL,
    cpu: { logicalCpus: 10, idleFraction: 0.68 },
    room: { cpu: 5.44, gib: 0.36 },
    belowCritical: false,
  },
  windows: {
    system: "windows",
    memory: WINDOWS,
    cpu: { logicalCpus: 6, idleFraction: 0.77 },
    room: { cpu: 3.7, gib: 2.148 },
    belowCritical: false,
  },
} satisfies Record<string, State>;
type StateName = keyof typeof STATES;
const NAMES = Object.keys(STATES) as StateName[];

function candidate(
  computerId: string | null,
  physicalComputerId: string,
  name: StateName,
  preferenceRank: number,
): PlacementCandidate {
  const { system, memory, cpu } = STATES[name];
  const used = memoryUsedBytes(memory);
  if (used === undefined) throw new Error(`The ${name} reading gives no memory figure.`);
  return {
    computerId,
    physicalComputerId,
    inReach: true,
    workEnabled: true,
    system,
    chip: "arm64",
    tools: { git: "available" },
    projectAccess: "available",
    resources: {
      status: "fresh",
      ageMs: 50,
      memoryUsedBytes: used,
      observation: {
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: 1,
        status: "sampled",
        sampleMs: 1951.6,
        cpu,
        memory,
      },
    },
    model: {
      result: {
        choice: {
          provider: "anthropic-claude",
          id: preferenceRank ? "claude-sonnet-5-5" : "claude-opus-5-5",
        },
        bucket: "high",
        rule: "R1a",
      },
      reasons: [],
      preferenceRank,
      requiresReasoningWait: false,
    },
  };
}

const AT_WORK: Record<string, (string | null)[] | undefined> = {
  "nobody read who is at work": undefined,
  "nobody at work": [],
  "a crewmate at work at home": [HOME],
  "a crewmate at work on the other computer": [MINI],
  "crewmates at work on both": [HOME, MINI],
  "a crewmate at work on an unidentified computer": [null],
};
const HELD = { "no start set aside": null, "a start set aside at home": HOME, elsewhere: MINI };
const BETTER = ["same", "home", "other"] as const;

type Case = {
  home: StateName;
  other: StateName;
  atWork: string;
  held: keyof typeof HELD;
  better: (typeof BETTER)[number];
  shared: boolean;
  profile: "standard" | "heavy";
};
const CASES: Case[] = NAMES.flatMap((home) =>
  NAMES.flatMap((other) =>
    Object.keys(AT_WORK).flatMap((atWork) =>
      (Object.keys(HELD) as (keyof typeof HELD)[]).flatMap((held) =>
        BETTER.flatMap((better) =>
          [false, true]
            // Two users of one physical computer run the same system.
            .filter((shared) => !shared || STATES[home].system === STATES[other].system)
            .flatMap((shared) =>
              (["standard", "heavy"] as const).map((profile) => ({
                home,
                other,
                atWork,
                held,
                better,
                shared,
                profile,
              })),
            ),
        ),
      ),
    ),
  ),
);

function decide(at: Case, atWork: (string | null)[] | undefined): PlacementDecision {
  const held = HELD[at.held];
  return evaluatePlacement({
    requirements: {
      ...resolvePlacementRequirements({
        home: { system: "macos", chip: "arm64" },
        project: { profile: at.profile },
        workingCopy: true,
      }),
      // A project cannot declare Windows, so its case is let past the platform check here.
      systems: ["macos", "windows"],
    },
    candidates: [
      candidate(null, HOME, at.home, at.better === "other" ? 1 : 0),
      candidate("mac-mini", at.shared ? HOME : MINI, at.other, at.better === "home" ? 1 : 0),
    ],
    reservations: held
      ? [{ orderId: "starting", physicalComputerId: held, demand: PLACEMENT_DEMANDS.standard }]
      : [],
    ...(atWork ? { atWork } : {}),
  });
}

/** The rule's own answer: the computer that takes the task, and whether it has room for it. */
function expected(at: Case): { computerId: string | null; short: boolean } | "waits" {
  const need = at.profile === "heavy" ? { cpu: 2, gib: 4 } : { cpu: 0.5, gib: 2 };
  const states = [STATES[at.home], STATES[at.other]] as const;
  const rows = ([null, "mac-mini"] as const).map((computerId, index) => {
    const id = index === 0 || at.shared ? HOME : MINI;
    const own: readonly State[] = at.shared ? states : [states[index] as State];
    const aside = HELD[at.held] === id ? { cpu: 0.5, gib: 2 } : { cpu: 0, gib: 0 };
    const cpu = Math.min(...own.map((state) => state.room.cpu)) - aside.cpu;
    const gib = Math.max(0, Math.min(...own.map((state) => state.room.gib)) - aside.gib);
    const working = AT_WORK[at.atWork];
    return {
      computerId,
      served: at.better === "same" || (at.better === "home") === (index === 0),
      cpu,
      cpuFits: cpu >= need.cpu,
      memoryFits: gib >= need.gib,
      room: Math.min(cpu / need.cpu, gib / need.gib),
      takesOne:
        own.every((state) => state.belowCritical) &&
        working !== undefined &&
        !working.includes(id) &&
        !working.includes(null) &&
        HELD[at.held] !== id,
    };
  });
  const able = rows.filter((row) => row.served && row.cpuFits);
  const roomy = able.filter((row) => row.memoryFits).sort((a, b) => b.room - a.room)[0];
  if (roomy) return { computerId: roomy.computerId, short: false };
  const one = able
    .filter((row) => row.takesOne)
    .sort((a, b) => b.room - a.room || b.cpu - a.cpu)[0];
  return one ? { computerId: one.computerId, short: true } : "waits";
}

const outcome = (decision: PlacementDecision) =>
  decision.chosen
    ? { computerId: decision.chosen.computerId, short: decision.oneTask === true }
    : "waits";

describe("one task at a time on a Mac short on memory", () => {
  it("chooses as the rule says in every case", () => {
    const wrong: unknown[] = [];
    const seen = { room: 0, short: 0, waits: 0 };
    for (const at of CASES) {
      const now = outcome(decide(at, AT_WORK[at.atWork]));
      const said = expected(at);
      seen[said === "waits" ? "waits" : said.short ? "short" : "room"] += 1;
      if (JSON.stringify(now) !== JSON.stringify(said)) wrong.push({ at, now, said });
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(CASES).toHaveLength(9_288);
    // Each kind of answer is reached, so no case list passes by emptiness.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(100);
  });

  it("changes no choice where a computer has room", () => {
    const changed = CASES.filter((at) => {
      const before = outcome(decide(at, undefined));
      return (
        before !== "waits" &&
        JSON.stringify(outcome(decide(at, AT_WORK[at.atWork]))) !== JSON.stringify(before)
      );
    });
    expect(changed.slice(0, 3)).toEqual([]);
  });

  it("marks a Mac whose one task is taken, and no computer at critical", () => {
    const marked = (at: Case) =>
      decide(at, AT_WORK[at.atWork]).candidates.filter((row) => row.oneTaskTaken);
    const alone: Case = {
      home: "warning, idle",
      other: "warning, no spare processor",
      atWork: "a crewmate at work at home",
      held: "no start set aside",
      better: "same",
      shared: false,
      profile: "standard",
    };
    expect(marked(alone).map((row) => row.computerId)).toEqual([null]);
    expect(marked({ ...alone, home: "critical" })).toEqual([]);
    const refused: PlacementRejection[] = ["memory-busy"];
    expect(marked(alone)[0]?.rejections).toEqual(refused);
  });

  it("starts at most one task without room at a time, whatever order tasks start and end in", () => {
    // Two Macs with one task each, sent in every order of seven steps.
    const steps = ["ask", "begin", "end", "critical", "warning"] as const;
    type Start = { on: string; phase: "aside" | "working"; short: boolean };
    let orders = 0;
    const most: number[] = [];
    const walk = (starts: Start[], level: "critical" | "warning", left: number) => {
      orders += 1;
      if (left === 0) return;
      for (const step of steps) {
        if (step === "critical" || step === "warning") {
          if (step !== level) walk(starts, step, left - 1);
          continue;
        }
        if (step === "ask") {
          const memory: StateName = level === "warning" ? "warning, idle" : "critical";
          const decision = evaluatePlacement({
            requirements: resolvePlacementRequirements({
              home: { system: "macos", chip: "arm64" },
              workingCopy: true,
            }),
            candidates: [
              candidate(null, HOME, memory, 0),
              candidate("mac-mini", MINI, "warning, idle", 0),
            ],
            reservations: starts.flatMap((start, index) =>
              start.phase === "aside"
                ? [
                    {
                      orderId: `task-${index}`,
                      physicalComputerId: start.on,
                      demand: PLACEMENT_DEMANDS.standard,
                    },
                  ]
                : [],
            ),
            atWork: starts.flatMap((start) => (start.phase === "working" ? [start.on] : [])),
          });
          const on = decision.chosen?.physicalComputerId;
          if (on) {
            if (level === "critical") expect(on).toBe(MINI);
            const next = [
              ...starts,
              { on, phase: "aside" as const, short: decision.oneTask === true },
            ];
            most.push(next.filter((start) => start.on === on && start.short).length);
            walk(next, level, left - 1);
          }
          continue;
        }
        for (const [index, start] of starts.entries()) {
          if (step === "begin" && start.phase === "aside")
            walk(starts.with(index, { ...start, phase: "working" }), level, left - 1);
          if (step === "end")
            walk(
              starts.filter((_each, other) => other !== index),
              level,
              left - 1,
            );
        }
      }
    };
    walk([], "warning", 7);
    expect(orders).toBeGreaterThan(1_000);
    expect(Math.max(...most)).toBe(1);
  });
});
