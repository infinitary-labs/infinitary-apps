import { join } from "node:path";
import type { LoadRun } from "@shared/load";
import type { ComputerResourcesView, ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { TypedWake } from "../orchestrator/wakes";
import { LoadLine } from "./loadLine";
import type { Held } from "./loadRunCalls";
import { type ProcessReading, processesFromPs } from "./processResources";
import { QuietRun } from "./quietRun";
import { QUIET_CPU, WORKED_TOTAL_MS } from "./quietStretch";
import { heldGroups, RunStretches } from "./runStretches";

// INF-11418, the captain's "Least-held first and the stuck-run wake": a run that uses
// almost no processor for 10 minutes while others wait wakes its crewmate with what it
// holds and how many wait (docs/heavy-runs.md, "A quiet run"). The reading is the 14-core
// Mac case the line's other tests read.
const reading: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 9.5 / 14 },
  memory: {
    totalBytes: 24 * 1024 ** 3,
    freeBytes: 16 * 1024 ** 3,
    availableBytes: 16 * 1024 ** 3,
    memoryPressure: "normal",
  },
};
const gib = 1024 ** 3;
const minute = 60_000;
const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

/** A recorded Mac group: the crewmate's wrapper (parent 4210) and its program, with its processor time. */
function group(pid: number, cpuTime: string, state = "S"): ProcessReading[] {
  return (
    processesFromPs(`  ${pid - 1}  4210  4210 0:00.02  2800 Tue Nov  3 21:25:10 2026 S
${pid}  ${pid - 1}  ${pid} ${cpuTime}  3100 Tue Nov  3 21:25:10 2026 ${state}
`) ?? []
  );
}

function fixture() {
  const clock = { now: 0 };
  let rows: ProcessReading[] = [];
  const line = new LoadLine({
    stateFile: join(scratchDir("quiet-line-"), "holds.json"),
    now: () => clock.now,
    wallClock: () => Date.parse("2026-12-09T21:00:00-08:00") + clock.now,
    processes: async () => rows,
    groupExists: () => true,
  });
  lines.push(line);
  return {
    clock,
    line,
    set: (next: ProcessReading[]) => {
      rows = next;
    },
    observe: (at: number) => {
      clock.now = at;
      line.observe(reading, rows);
    },
    run: (taskId: string): LoadRun => {
      const run = line.snapshot().runs.find((each) => each.taskId === taskId);
      if (!run) throw new Error(`No run of ${taskId}`);
      return run;
    },
  };
}

describe("a quiet heavy run", () => {
  it("counts how long a running run's processes used almost no processor, and starts again when they work", async () => {
    const f = fixture();
    f.set(group(5102, "0:00.03"));
    f.observe(0);
    await f.line.forTask("lab").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: 2 * gib } });
    f.observe(2_000);
    expect(f.run("lab")).toMatchObject({ state: "running" });
    expect(f.run("lab").quietMs).toBeUndefined();
    // A second of processor time in two seconds: the program works, and its stretch begins.
    f.set(group(5102, "0:01.03"));
    f.observe(4_000);
    expect(f.run("lab").quietMs).toBe(0);
    // Two seconds of processor time over ten minutes is under 5% of one processor.
    f.set(group(5102, "0:03.03"));
    f.observe(4_000 + 10 * minute);
    expect(f.run("lab").quietMs).toBe(10 * minute);
    // A minute of processor time over the next two minutes is half a processor: it works.
    f.set(group(5102, "1:03.03"));
    f.observe(4_000 + 12 * minute);
    expect(f.run("lab").quietMs).toBe(0);
  });

  // A stretch lives in memory: after a restart, or a table it could not read, the line
  // first reads a run that may have stopped working long before.
  it("counts a run quiet from the first table that shows it already used seconds of processor time", async () => {
    const f = fixture();
    f.set(group(5102, "0:12.40"));
    f.observe(0);
    await f.line.forTask("lab").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: 2 * gib } });
    f.observe(2_000);
    expect(f.run("lab").quietMs).toBe(0);
    f.observe(2_000 + 10 * minute);
    expect(f.run("lab").quietMs).toBe(10 * minute);
  });

  it("has no quiet stretch while a process's processor time cannot be read", async () => {
    const f = fixture();
    const unread = (cpuTime: string) =>
      group(5102, cpuTime).map(({ cpuMs: _cpuMs, ...row }) => row);
    f.set(group(5102, "0:00.03"));
    f.observe(0);
    await f.line.forTask("lab").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: 2 * gib } });
    f.set(unread("0:00.03"));
    f.observe(2_000);
    f.observe(2_000 + 10 * minute);
    expect(f.run("lab").quietMs).toBeUndefined();
  });

  it("wakes the run's crewmate once, with what it holds and how many wait, only while another run waits", async () => {
    const f = fixture();
    const steered: [string, TypedWake][] = [];
    const quiet = new QuietRun({
      open: (taskId) => taskId === "lab",
      woken: () => false,
      steer: (taskId, wake) => steered.push([taskId, wake]),
    });
    const view = (): ComputerResourcesView => ({
      computers: [
        {
          computerId: "mac-mini",
          label: "Mac mini",
          reading: { status: "fresh", observation: reading, ageMs: 0 },
          load: { status: "fresh", ...f.line.snapshot() },
        },
      ],
    });
    f.set(group(5102, "0:00.03"));
    f.observe(0);
    await f.line.forTask("lab").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: 2 * gib } });
    f.observe(2_000);
    f.set(group(5102, "0:01.03"));
    f.observe(4_000);
    // Quiet for 10 minutes with nothing waiting: nobody waits on its room.
    f.observe(4_000 + 10 * minute);
    quiet.observe(view());
    expect(steered).toEqual([]);

    // A run that needs more processors than are left joins and waits.
    f.set([...group(5102, "0:01.03"), ...group(5203, "0:00.03")]);
    const waiting = await f.line
      .forTask("other")
      .claim({ pid: 5203, demand: { cpu: 7, memoryBytes: gib } });
    expect(waiting.state).toBe("waiting");
    quiet.observe(view());
    quiet.observe(view());
    const lab = f.run("lab");
    expect(steered).toEqual([
      [
        "lab",
        {
          once: `heavy-run-quiet:mac-mini:${lab.id}`,
          facts: {
            kind: "heavy-run-quiet",
            label: "Mac mini",
            hold: lab.id,
            demand: { cpu: 1, memoryBytes: 2 * gib },
            quietMs: 10 * minute,
            runningMs: 10 * minute + 4_000,
            waiting: 1,
          },
        },
      ],
    ]);
  });

  it("tells nothing for a run of a closed task, or one its lane already heard", async () => {
    const f = fixture();
    const steered: string[] = [];
    const heard = new Set<string>();
    const quiet = new QuietRun({
      open: (taskId) => taskId !== "closed",
      woken: (_taskId, once) => heard.has(once),
      steer: (taskId) => steered.push(taskId),
    });
    f.set([...group(5102, "0:00.03"), ...group(5203, "0:00.03"), ...group(5304, "0:00.03")]);
    f.observe(0);
    await f.line.forTask("closed").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: gib } });
    const told = await f.line
      .forTask("told")
      .claim({ pid: 5203, demand: { cpu: 1, memoryBytes: gib } });
    await f.line.forTask("other").claim({ pid: 5304, demand: { cpu: 7, memoryBytes: gib } });
    f.observe(2_000);
    f.set([...group(5102, "0:01.03"), ...group(5203, "0:01.03"), ...group(5304, "0:00.03")]);
    f.observe(4_000);
    f.observe(4_000 + 10 * minute);
    expect(f.run("told").quietMs).toBe(10 * minute);
    heard.add(`heavy-run-quiet:home:${told.id}`);
    quiet.observe({
      computers: [
        {
          computerId: null,
          label: "This computer",
          reading: { status: "fresh", observation: reading, ageMs: 0 },
          load: { status: "fresh", ...f.line.snapshot() },
        },
      ],
    });
    expect(steered).toEqual([]);
  });

  // INF-11500: most runs place themselves, holding their place with `cat` while the work
  // runs in another process group, so the held group never works.
  it("never counts a run quiet whose own group has not been seen working", async () => {
    const f = fixture();
    const steered: string[] = [];
    const quiet = new QuietRun({
      open: () => true,
      woken: () => false,
      steer: (taskId) => steered.push(taskId),
    });
    // 0.41 s in all: what a placeholder hold's wrapper had used after waiting 45 minutes.
    f.set([...group(5102, "0:00.41"), ...group(5203, "0:00.03")]);
    f.observe(0);
    await f.line.forTask("placed").claim({ pid: 5102, demand: { cpu: 2, memoryBytes: 2 * gib } });
    const other = await f.line
      .forTask("other")
      .claim({ pid: 5203, demand: { cpu: 7, memoryBytes: gib } });
    expect(other.state).toBe("waiting");
    for (const at of [2_000, 4_000, 15 * minute, 30 * minute]) f.observe(at);
    expect(f.run("placed").quietMs).toBeUndefined();
    quiet.observe({
      computers: [
        {
          computerId: null,
          label: "This computer",
          reading: { status: "fresh", observation: reading, ageMs: 0 },
          load: { status: "fresh", ...f.line.snapshot() },
        },
      ],
    });
    expect(steered).toEqual([]);
  });

  // Issue #2887: a run suspended at startup (state T, e.g. SIGSTOP/SIGTTOU) used far
  // under WORKED_TOTAL_MS before stopping, so ignoring stopped processes left quietMs undefined
  // forever and kept the run holding its place in the line unnoticed.
  it("counts a run quiet at once when a living process in its group is stopped, and wakes its crewmate", async () => {
    const f = fixture();
    const steered: [string, TypedWake][] = [];
    const quiet = new QuietRun({
      open: (taskId) => taskId === "lab",
      woken: () => false,
      steer: (taskId, wake) => steered.push([taskId, wake]),
    });
    f.set([...group(5102, "0:00.03", "T"), ...group(5203, "0:00.03", "S")]);
    f.observe(0);
    await f.line.forTask("lab").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: 2 * gib } });
    const waiting = await f.line
      .forTask("other")
      .claim({ pid: 5203, demand: { cpu: 7, memoryBytes: gib } });
    expect(waiting.state).toBe("waiting");
    f.observe(2_000);
    expect(f.run("lab").quietMs).toBe(0);
    f.observe(2_000 + 10 * minute);
    expect(f.run("lab").quietMs).toBe(10 * minute);
    quiet.observe({
      computers: [
        {
          computerId: "linux-box",
          label: "Linux box",
          reading: { status: "fresh", observation: reading, ageMs: 0 },
          load: { status: "fresh", ...f.line.snapshot() },
        },
      ],
    });
    const lab = f.run("lab");
    expect(steered).toEqual([
      [
        "lab",
        {
          once: `heavy-run-quiet:linux-box:${lab.id}`,
          facts: {
            kind: "heavy-run-quiet",
            label: "Linux box",
            hold: lab.id,
            demand: { cpu: 1, memoryBytes: 2 * gib },
            quietMs: 10 * minute,
            runningMs: 10 * minute + 2_000,
            waiting: 1,
          },
        },
      ],
    ]);
    // Resuming and doing real work (a minute of CPU over the next two minutes) resets the quiet stretch back to 0.
    f.set([...group(5102, "1:00.03", "R"), ...group(5203, "0:00.03", "S")]);
    f.observe(2_000 + 12 * minute);
    expect(f.run("lab").quietMs).toBe(0);
  });

  // Issue #2887: when a wrapper like `timeout` moves the payload into a
  // child process group and the payload stops (T) while the supervisor stays sleeping (S),
  // the run still counts as quiet and wakes its crewmate, and clears if the child resumes.
  it("counts a run quiet when a descendant in a child process group is stopped while the supervisor sleeps", async () => {
    const f = fixture();
    const steered: [string, TypedWake][] = [];
    const quiet = new QuietRun({
      open: (taskId) => taskId === "lab",
      woken: () => false,
      steer: (taskId, wake) => steered.push([taskId, wake]),
    });
    const subGroup = (childState: "T" | "R"): ProcessReading[] => [
      ...group(5102, "0:00.02", "S"),
      {
        pid: 5103,
        parent: 5102,
        group: 5103,
        started: "Tue Nov  3 21:25:10 2026",
        cpuMs: 10,
        residentBytes: 2048 * 1024,
      },
      {
        pid: 5104,
        parent: 5103,
        group: 5103,
        started: "Tue Nov  3 21:25:10 2026",
        cpuMs: 30,
        residentBytes: 8192 * 1024,
        ...(childState === "T" ? { stopped: true } : {}),
      },
      ...group(5203, "0:00.03", "S"),
    ];
    f.set(subGroup("T"));
    f.observe(0);
    await f.line.forTask("lab").claim({ pid: 5102, demand: { cpu: 1, memoryBytes: 2 * gib } });
    const waiting = await f.line
      .forTask("other")
      .claim({ pid: 5203, demand: { cpu: 7, memoryBytes: gib } });
    expect(waiting.state).toBe("waiting");
    f.observe(2_000);
    expect(f.run("lab").quietMs).toBe(0);
    f.observe(2_000 + 10 * minute);
    expect(f.run("lab").quietMs).toBe(10 * minute);
    quiet.observe({
      computers: [
        {
          computerId: "linux-box",
          label: "Linux box",
          reading: { status: "fresh", observation: reading, ageMs: 0 },
          load: { status: "fresh", ...f.line.snapshot() },
        },
      ],
    });
    expect(steered).toHaveLength(1);
    expect(steered[0]?.[1].facts).toMatchObject({
      kind: "heavy-run-quiet",
      hold: f.run("lab").id,
      quietMs: 10 * minute,
      waiting: 1,
    });
    // Once the descendant is no longer stopped, a run whose own group never worked clears quietMs.
    f.set(subGroup("R"));
    f.observe(4_000 + 10 * minute);
    expect(f.run("lab").quietMs).toBeUndefined();
  });

  /**
   * Formal verification, bounded (every sequence of length 1..4 over 9 reading kinds = 7,380
   * sequences on RunStretches with real process-table rows): across any sequence of readable
   * process tables for a running heavy run, a run that has already worked (at least
   * WORKED_TOTAL_MS on its first readable table or above QUIET_CPU between readings) or
   * currently holds a living stopped process (in its own group or among its descendants)
   * advances its quiet stretch while its average processor use stays at or below 5 percent,
   * resets to zero whenever its average processor use rises above 5 percent, stays unmeasured
   * when any process lacks processor time or the group is empty, and never marks an unstopped
   * group that has never worked as quiet.
   */
  it("matches the quiet-stretch rule across every sequence of up to 4 reading kinds", () => {
    const KINDS = [
      "idle",
      "working",
      "lightBurst",
      "alreadyWorked",
      "stopped",
      "descendantStopped",
      "exitedStopped",
      "unreadable",
      "empty",
    ] as const;
    type Kind = (typeof KINDS)[number];
    type HistorySample =
      | { readable: false; at: number }
      | { readable: true; at: number; cpuMs: number; livingStopped: boolean };

    const STEP_MS = 2_000;
    const held: Held = {
      id: "11111111-1111-4111-8111-111111111111",
      taskId: "lab",
      demand: { cpu: 1, memoryBytes: 2 * gib },
      pid: 5102,
      started: "linux:100",
      state: "running",
    };
    const baseRow: ProcessReading = {
      pid: 5102,
      parent: 5101,
      group: 5102,
      started: "linux:100",
      residentBytes: 4096,
      cpuMs: 30,
    };
    // An unrelated stopped process in another process tree must never mark this run stopped.
    const unrelatedStopped: ProcessReading = {
      pid: 9001,
      parent: 1,
      group: 9001,
      started: "linux:50",
      residentBytes: 4096,
      cpuMs: 500,
      stopped: true,
    };
    const childGroupWrapper: ProcessReading = {
      pid: 5103,
      parent: 5102,
      group: 5103,
      started: "linux:101",
      residentBytes: 4096,
      cpuMs: 10,
    };
    const childGroupStopped: ProcessReading = {
      pid: 5104,
      parent: 5103,
      group: 5103,
      started: "linux:102",
      residentBytes: 4096,
      cpuMs: 0,
      stopped: true,
    };
    const exitedInGroup: ProcessReading = {
      pid: 5105,
      parent: 5102,
      group: 5102,
      started: "linux:103",
      residentBytes: 0,
      cpuMs: 0,
      exited: true,
      stopped: true,
    };
    const exitedDescendant: ProcessReading = {
      pid: 5106,
      parent: 5102,
      group: 5106,
      started: "linux:104",
      residentBytes: 0,
      cpuMs: 0,
      exited: true,
      stopped: true,
    };

    // Declarative specification over the full reading history, derived directly from the rule.
    function expectedQuietMs(history: readonly HistorySample[]): number | undefined {
      let suffixStart = history.length;
      while (suffixStart > 0 && history[suffixStart - 1]?.readable) suffixStart--;
      const suffix = history
        .slice(suffixStart)
        .filter((s): s is Extract<HistorySample, { readable: true }> => s.readable);
      const first = suffix[0];
      const latest = suffix[suffix.length - 1];
      if (!first || !latest) return undefined;

      let firstWorked = first.cpuMs >= WORKED_TOTAL_MS ? 0 : -1;
      if (firstWorked === -1) {
        for (let i = 1; i < suffix.length; i++) {
          const prev = suffix[i - 1];
          const cur = suffix[i];
          if (prev && cur && cur.cpuMs - prev.cpuMs > QUIET_CPU * (cur.at - prev.at)) {
            firstWorked = i;
            break;
          }
        }
      }

      if (firstWorked !== -1) {
        let stretchStart = firstWorked;
        for (let i = firstWorked + 1; i < suffix.length; i++) {
          const origin = suffix[stretchStart];
          const cur = suffix[i];
          if (origin && cur && cur.cpuMs - origin.cpuMs > QUIET_CPU * (cur.at - origin.at)) {
            stretchStart = i;
          }
        }
        const origin = suffix[stretchStart];
        return origin ? Math.floor(latest.at - origin.at) : undefined;
      }

      if (!latest.livingStopped) return undefined;
      let stoppedStart = suffix.length - 1;
      while (stoppedStart > 0 && suffix[stoppedStart - 1]?.livingStopped) stoppedStart--;
      const origin = suffix[stoppedStart];
      return origin ? Math.floor(latest.at - origin.at) : undefined;
    }

    const sequences: Kind[][] = [];
    const build = (prefix: Kind[], length: number) => {
      if (prefix.length === length) {
        sequences.push(prefix);
        return;
      }
      for (const kind of KINDS) build([...prefix, kind], length);
    };
    for (let length = 1; length <= 4; length++) build([], length);
    expect(sequences).toHaveLength(9 + 81 + 729 + 6561);

    for (const seq of sequences) {
      const stretches = new RunStretches();
      const history: HistorySample[] = [];
      let cpuMs = 30;
      let at = 0;
      for (const kind of seq) {
        at += STEP_MS;
        if (kind === "working") cpuMs += 1_000;
        else if (kind === "lightBurst") cpuMs += 150;
        else if (kind === "alreadyWorked") cpuMs = Math.max(cpuMs, WORKED_TOTAL_MS);

        const processes: ProcessReading[] =
          kind === "empty"
            ? [unrelatedStopped]
            : kind === "unreadable"
              ? [unrelatedStopped, { ...baseRow, cpuMs: undefined }]
              : kind === "stopped"
                ? [unrelatedStopped, { ...baseRow, cpuMs, stopped: true }]
                : kind === "descendantStopped"
                  ? [unrelatedStopped, { ...baseRow, cpuMs }, childGroupWrapper, childGroupStopped]
                  : kind === "exitedStopped"
                    ? [unrelatedStopped, { ...baseRow, cpuMs }, exitedInGroup, exitedDescendant]
                    : [unrelatedStopped, { ...baseRow, cpuMs }];

        stretches.readQuiet([held], heldGroups([held], processes), at, processes);

        if (kind === "empty" || kind === "unreadable") {
          history.push({ readable: false, at });
        } else {
          history.push({
            readable: true,
            at,
            cpuMs,
            livingStopped: kind === "stopped" || kind === "descendantStopped",
          });
        }

        expect(stretches.of(held).quietMs, `sequence ${seq.join(" -> ")} at ${at}`).toBe(
          expectedQuietMs(history),
        );
      }
    }
  });
});
