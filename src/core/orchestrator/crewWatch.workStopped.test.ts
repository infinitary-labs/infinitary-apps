/**
 * The work-stopped wake: a turn's open call
 * with no result ten minutes after the work beside it stopped, told once per
 * quiet stretch, and the facts the quiet wake carries beside it. Each case
 * drives a real CrewSupervisor through the crew harness; the program readings
 * are the facts one computer's sampler gives (`taskWork.integration.test.ts` reads real ones).
 */

import type { LoadRun } from "@shared/load";
import type { TaskWork } from "@shared/resources";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import type { ProcessReading } from "../placed/processResources";
import { TaskWorkTracker } from "../placed/taskWork";
import { QUIET_CARD_MS } from "./crewWatch";

fakeCrewTimersEachTest();

const MINUTE = 60_000;
const WAIT_LOOP = 'until ! pgrep -f "src/cli.js bench"; do sleep 30; done';

/** A turn inside a wait loop's call, with the program readings `work` gives for a time. */
async function stalledTurn(
  work: (now: number, start: number) => TaskWork | undefined,
  options: Parameters<typeof setup>[1] = {},
) {
  const crewmate = fakeCrewmate();
  let start = 0;
  let clock = 0;
  const made = setup(crewmate, { ...options, taskWork: () => work(clock, start) });
  const { taskId } = await made.supervisor.intake.commission({
    title: "Run the bench",
    intent: intentOf("run the bench"),
  });
  await tick();
  start = Date.now();
  clock = start;
  crewmate.emit({
    type: "tool_start",
    taskId,
    callId: "wait-1",
    toolName: "Bash",
    command: WAIT_LOOP,
  });
  const check = async (minutes: number) => {
    clock = start + minutes * MINUTE;
    vi.setSystemTime(clock);
    made.supervisor.watch.checkQuietTasks(clock);
    await tick();
  };
  const stopped = () => made.ops.filter((line) => line.includes("work beside"));
  return { ...made, crewmate, taskId, check, stopped };
}

/** A bench that ran 22 minutes and ended five minutes after the call began. */
const benchEnded =
  (extra: Partial<TaskWork> = {}) =>
  (now: number, start: number): TaskWork => {
    const endedAt = start + 5 * MINUTE;
    return {
      programs: ["bash", "sleep"],
      windowMs: 10 * MINUTE,
      cpuCores: 0.003,
      ...(now >= endedAt
        ? { lastEnded: { name: "node", agoMs: now - endedAt, livedMs: 22 * MINUTE } }
        : {}),
      ...extra,
    };
  };

describe("the work-stopped wake", () => {
  // The December 11 stall: a bench started by nohup ended, and the wait loop's pgrep
  // matched its own shell, so the open call could never return.
  it("wakes once, ten minutes after a program beside the open call ended", async () => {
    const { check, stopped } = await stalledTurn(benchEnded());
    await check(14);
    expect(stopped()).toHaveLength(0);
    await check(15);
    expect(stopped()).toHaveLength(1);
    expect(stopped()[0]).toContain("ten minutes after a program of the task ended");
    expect(stopped()[0]).toContain(`running \`${WAIT_LOOP}\``);
    expect(stopped()[0]).toContain("The last program to end was node, 10 minutes ago");
    await check(16);
    await check(45);
    expect(stopped()).toHaveLength(1);
  });

  it("wakes again for a new quiet stretch of the same turn, after the turn moved and another program ended", async () => {
    const { check, stopped, crewmate, taskId } = await stalledTurn((now, start) => {
      const second = now >= start + 20 * MINUTE;
      const endedAt = start + (second ? 20 : 5) * MINUTE;
      return {
        programs: ["bash"],
        windowMs: 10 * MINUTE,
        cpuCores: 0.003,
        ...(now >= endedAt
          ? {
              lastEnded: {
                name: second ? "pnpm" : "node",
                agoMs: now - endedAt,
                livedMs: 5 * MINUTE,
              },
            }
          : {}),
      };
    });
    await check(15);
    expect(stopped()).toHaveLength(1);
    await check(17);
    crewmate.emit({ type: "assistant_delta", taskId, text: "still waiting" });
    await check(18);
    expect(stopped()).toHaveLength(1);
    await check(30);
    expect(stopped()).toHaveLength(2);
    expect(stopped()[1]).toContain("The last program to end was pnpm");
  });

  it("does not wake when the call returned, or the turn moved after the program ended", async () => {
    const returned = await stalledTurn(benchEnded());
    returned.crewmate.emit({
      type: "tool_end",
      taskId: returned.taskId,
      callId: "wait-1",
      toolName: "Bash",
      isError: false,
    });
    await returned.check(15);
    expect(returned.stopped()).toHaveLength(0);

    const moved = await stalledTurn(benchEnded());
    await moved.check(7);
    moved.crewmate.emit({ type: "assistant_delta", taskId: moved.taskId, text: "waiting" });
    await moved.check(15);
    expect(moved.stopped()).toHaveLength(0);
  });

  it("wakes when the programs that worked have used under 0.05 of a core for ten minutes", async () => {
    const { check, stopped } = await stalledTurn((now, start) => ({
      programs: ["node"],
      windowMs: 10 * MINUTE,
      cpuCores: 0.01,
      quietMs: Math.max(0, now - (start + 3 * MINUTE)),
    }));
    await check(12);
    expect(stopped()).toHaveLength(0);
    await check(13);
    expect(stopped()).toHaveLength(1);
    expect(stopped()[0]).toContain("used under 0.05 of a core");
    expect(stopped()[0]).toContain("Its programs now: node.");
  });

  it("stays silent where no reading of the task's programs reached the home", async () => {
    const { check, stopped } = await stalledTurn(() => undefined);
    await check(45);
    expect(stopped()).toHaveLength(0);
  });

  it("names the open call's command and the task's programs in the quiet wake", async () => {
    const { check, ops } = await stalledTurn(benchEnded({ cpuCores: 0.02 }));
    await check(QUIET_CARD_MS / MINUTE + 1);
    const quiet = ops.find((line) => line.includes("has produced no events"));
    expect(quiet).toContain(`no result from Bash since`);
    expect(quiet).toContain(`running \`${WAIT_LOOP}\``);
    expect(quiet).toContain("Its programs now: bash, sleep.");
    expect(quiet).toContain("They used 0.02 of a core over the last 10 minutes.");
    expect(quiet).toContain("The last program to end was node");
  });

  it("names the open call's command and the task's programs in the quiet wake's repeat", async () => {
    const { check, ops } = await stalledTurn(benchEnded({ cpuCores: 0.02 }));
    await check(21);
    await check(51);
    const long = ops.filter((line) => line.includes("may be stuck")).at(1);
    expect(long).toContain("repeats the wake sent thirty minutes ago");
    expect(long).toContain(`running \`${WAIT_LOOP}\``);
    expect(long).toContain("Its programs now: bash, sleep.");
    expect(long).toContain("They used 0.02 of a core over the last 10 minutes.");
    expect(long).toContain("The last program to end was node");
  });

  it("gives no wake while a program the task started still works, however long the call is open", async () => {
    const { check, stopped } = await stalledTurn(() => ({
      programs: ["node"],
      windowMs: 10 * MINUTE,
      cpuCores: 0.9,
      quietMs: 0,
    }));
    await check(15);
    await check(60);
    expect(stopped()).toHaveLength(0);
  });

  it("gives no wake while the task's run waits in its computer's heavy-run line", async () => {
    const waiting = { state: "waiting", ageMs: 40 * MINUTE, ahead: 2 } as LoadRun;
    const { check, stopped } = await stalledTurn(
      (now, start) => ({
        programs: ["node"],
        windowMs: 10 * MINUTE,
        cpuCores: 0,
        quietMs: Math.max(0, now - (start + 3 * MINUTE)),
      }),
      { lineRun: () => waiting },
    );
    await check(30);
    expect(stopped()).toHaveLength(0);
  });

  // The tracker is the one each computer's sampler runs: its readings of a bench that
  // worked and then ended reach the wake through the home's taskWork option.
  it("names the program from the tracker's readings of a bench that ended", async () => {
    const tracker = new TaskWorkTracker();
    const bench = (cpuMs: number): ProcessReading => ({
      pid: 4100,
      parent: 1,
      group: 4100,
      started: "start-1",
      name: "node",
      cpuMs,
      residentBytes: 80_000_000,
    });
    const owners = new Map([[4100, "task"]]);
    let clock = 0;
    const { check, stopped } = await stalledTurn((at, start) => {
      const now = at - start;
      for (; clock <= now; clock += 2_000) {
        const alive = clock < 5 * MINUTE;
        tracker.update(alive ? [bench(clock)] : [], owners, clock);
      }
      return tracker.facts("task", now);
    });
    await check(14);
    expect(stopped()).toHaveLength(0);
    await check(15);
    expect(stopped()).toHaveLength(1);
    expect(stopped()[0]).toContain("The last program to end was node");
  });

  it("gives no wake when a program ended but the programs left still use the processor", async () => {
    const { check, stopped } = await stalledTurn(benchEnded({ cpuCores: 0.8 }));
    await check(15);
    await check(45);
    expect(stopped()).toHaveLength(0);
  });
});
