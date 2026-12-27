import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RESOURCE_MAX_AGE_MS, type ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { JOURNAL_FILE, type LoadJobs, LoadLine } from "./loadLine";
import type { Held } from "./loadRunCalls";
import { type ProcessReading, processesFromPs } from "./processResources";

const identities =
  processesFromPs(`  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026
  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026
`) ?? [];

const reading: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: 0 },
  memory: {
    totalBytes: 24 * 1024 ** 3,
    freeBytes: 16 * 1024 ** 3,
    availableBytes: 16 * 1024 ** 3,
    memoryPressure: "normal",
  },
};

const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});

function rowAt(rows: ProcessReading[], index: number): ProcessReading {
  const row = rows[index];
  if (!row) throw new Error("The recorded process identity is missing");
  return row;
}

describe("host admission (checkDemand and reserveHost)", () => {
  const gib = 1024 ** 3;

  function hostFixture(extra?: Partial<ConstructorParameters<typeof LoadLine>[0]>) {
    const dir = scratchDir("host-admission-");
    const stateFile = join(dir, "holds.json");
    const rows: ProcessReading[] = identities.map((row) => ({ ...row }));
    const clock = { now: 1_000 };
    const moving = new Set<string>();
    const overridden = new Set<string>();
    let schedulerOn = true;
    const line = new LoadLine({
      stateFile,
      now: () => clock.now,
      wallClock: () => clock.now,
      processes: async () => rows,
      groupExists: (group) => rows.some((r) => r.group === group && !r.exited),
      moving: () => moving,
      overridden: (taskId) => overridden.has(taskId),
      scheduler: () => schedulerOn,
      ...extra,
    });
    lines.push(line);
    return {
      dir,
      stateFile,
      rows,
      clock,
      moving,
      overridden,
      setScheduler: (on: boolean) => {
        schedulerOn = on;
      },
      line,
    };
  }

  it("checkDemand reports every status purely without mutating state, holds.json, or journal", async () => {
    const f = hostFixture();
    const small = { cpu: 2, memoryBytes: 1 * gib };

    expect(f.line.checkDemand("task-a", small)).toEqual({
      admit: true,
      status: "readings-unavailable",
    });

    f.moving.add("task-a");
    expect(f.line.checkDemand("task-a", small)).toEqual({ admit: false, status: "moving" });
    f.moving.delete("task-a");

    f.setScheduler(false);
    expect(f.line.checkDemand("task-a", { cpu: 100, memoryBytes: 100 * gib })).toEqual({
      admit: true,
      status: "ready",
    });
    f.setScheduler(true);

    f.line.observe(
      { ...reading, memory: { ...reading.memory, memoryPressure: "warning" } },
      f.rows,
      f.clock.now,
    );
    expect(f.line.checkDemand("task-a", small)).toEqual({
      admit: true,
      status: "pressure",
      pressure: "warning",
    });

    const normal = {
      ...reading,
      cpu: { logicalCpus: 14, idleFraction: 10 / 14 },
      memory: {
        totalBytes: 24 * gib,
        freeBytes: 10 * gib,
        availableBytes: 10 * gib,
        memoryPressure: "normal" as const,
      },
    };
    f.line.observe(normal, f.rows, f.clock.now);
    expect(f.line.checkDemand("task-a", small)).toEqual({ admit: true, status: "ready" });

    const maxMemoryBytes = Math.floor(24 * gib * 0.9);
    expect(f.line.checkDemand("task-a", { cpu: 1, memoryBytes: maxMemoryBytes + 1 })).toEqual({
      admit: false,
      status: "exceeds-computer",
      maxMemoryBytes,
    });

    f.overridden.add("task-a");
    expect(f.line.checkDemand("task-a", { cpu: 1, memoryBytes: maxMemoryBytes + 1 })).toEqual({
      admit: true,
      status: "ready",
    });
    f.overridden.delete("task-a");

    f.clock.now += RESOURCE_MAX_AGE_MS + 1;
    expect(f.line.checkDemand("task-a", small)).toEqual({
      admit: true,
      status: "readings-unavailable",
    });
    f.line.observe(normal, f.rows, f.clock.now);

    expect(existsSync(f.stateFile)).toBe(false);
    expect(f.line.active).toBe(false);
    expect(f.line.snapshot().runs).toEqual([]);
    await f.line.journalLog.written();
    expect(existsSync(join(f.dir, JOURNAL_FILE))).toBe(false);

    f.line.dispose();
    expect(f.line.checkDemand("task-a", small)).toEqual({ admit: false, status: "unavailable" });
  });

  it("checkDemand reports would-wait for capacity, line, and disk across active host reservations", async () => {
    const f = hostFixture();
    const normal = {
      ...reading,
      cpu: { logicalCpus: 14, idleFraction: 10 / 14 },
      memory: {
        totalBytes: 24 * gib,
        freeBytes: 12 * gib,
        availableBytes: 12 * gib,
        memoryPressure: "normal" as const,
      },
    };
    f.line.observe(normal, f.rows, f.clock.now);

    const first = await f.line.reserveHost("task-1", { cpu: 6, memoryBytes: 6 * gib });
    expect(first.admitted).toBe(true);
    if (!first.admitted) return;

    expect(f.line.checkDemand("task-2", { cpu: 4, memoryBytes: 1 * gib })).toEqual({
      admit: true,
      status: "would-wait",
      reason: "capacity",
      ahead: 0,
      free: { cpu: 2, memoryBytes: expect.any(Number) },
    });

    const secondPromise = f.line.reserveHost("task-2", { cpu: 4, memoryBytes: 1 * gib });
    expect(f.line.checkDemand("task-3", { cpu: 4, memoryBytes: 1 * gib })).toEqual({
      admit: true,
      status: "would-wait",
      reason: "line",
      ahead: 1,
    });

    f.line.observeDisk({
      volumes: [{ freeBytes: 5 * gib, work: true, tasks: ["task-1", "task-3"] }],
    });
    expect(f.line.checkDemand("task-3", { cpu: 1, memoryBytes: 1 * gib })).toEqual({
      admit: true,
      status: "would-wait",
      reason: "disk",
      ahead: 1,
    });

    first.admission.release("done", "left");
    const second = await secondPromise;
    expect(second.admitted).toBe(true);
    if (second.admitted) second.admission.release("done", "left");
  });

  it("checkDemand returns unavailable when holds.json is unreadable", () => {
    const dir = scratchDir("host-unreadable-");
    const stateFile = join(dir, "holds.json");
    writeFileSync(stateFile, "{not json");
    const line = new LoadLine({ stateFile });
    lines.push(line);
    expect(line.checkDemand("task-a", { cpu: 1, memoryBytes: gib })).toEqual({
      admit: false,
      status: "unavailable",
    });
  });

  it("reserveHost never persists pre-attach, queues and admits on release, and handles cancel/moving/exceeds/scheduler-off", async () => {
    const f = hostFixture();
    const tight = {
      ...reading,
      cpu: { logicalCpus: 14, idleFraction: 5 / 14 },
      memory: {
        totalBytes: 24 * gib,
        freeBytes: 10 * gib,
        availableBytes: 10 * gib,
        memoryPressure: "normal" as const,
      },
    };
    f.line.observe(tight, f.rows, f.clock.now);

    const preAborted = new AbortController();
    preAborted.abort();
    expect(
      await f.line.reserveHost("task-a", { cpu: 1, memoryBytes: gib }, preAborted.signal),
    ).toEqual({ admitted: false, reason: "cancelled" });

    f.moving.add("task-moving");
    expect(await f.line.reserveHost("task-moving", { cpu: 1, memoryBytes: gib })).toEqual({
      admitted: false,
      reason: "moving",
    });
    f.moving.delete("task-moving");

    expect(await f.line.reserveHost("task-big", { cpu: 1, memoryBytes: 23 * gib })).toEqual({
      admitted: false,
      reason: "exceeds-computer",
    });

    const first = await f.line.reserveHost("task-1", { cpu: 4, memoryBytes: 2 * gib });
    expect(first.admitted).toBe(true);
    if (!first.admitted) return;
    expect(existsSync(f.stateFile)).toBe(false);
    expect(f.line.active).toBe(true);
    expect(f.line.holdsRun()).toBe(true);
    expect(f.line.taskIds()).toEqual(["task-1"]);
    expect(f.line.snapshot().runs).toMatchObject([
      { id: first.admission.id, taskId: "task-1", state: "running" },
    ]);

    const abort2 = new AbortController();
    const secondP = f.line.reserveHost("task-2", { cpu: 4, memoryBytes: 2 * gib }, abort2.signal);
    expect(f.line.taskIds()).toEqual(["task-1", "task-2"]);
    expect(f.line.snapshot().runs).toMatchObject([
      { id: first.admission.id, state: "running" },
      { taskId: "task-2", state: "waiting" },
    ]);
    abort2.abort();
    expect(await secondP).toEqual({ admitted: false, reason: "cancelled" });
    expect(f.line.taskIds()).toEqual(["task-1"]);

    const thirdP = f.line.reserveHost("task-3", { cpu: 4, memoryBytes: 2 * gib });
    f.moving.add("task-3");
    f.line.reconsider();
    expect(await thirdP).toEqual({ admitted: false, reason: "moving" });
    f.moving.delete("task-3");

    const fourthP = f.line.reserveHost("task-4", { cpu: 4, memoryBytes: 2 * gib });
    first.admission.release("revalidation failed", "left");
    first.admission.release("duplicate release is a no-op", "left");
    const fourth = await fourthP;
    expect(fourth.admitted).toBe(true);
    if (!fourth.admitted) return;
    fourth.admission.release("done", "left");
    expect(f.line.active).toBe(false);
    expect(existsSync(f.stateFile)).toBe(false);
  });

  it("reserveHost with scheduler off admits immediately and still accounts for attached process", async () => {
    const f = hostFixture();
    f.setScheduler(false);
    const outcome = await f.line.reserveHost("task-off", { cpu: 8, memoryBytes: 8 * gib });
    expect(outcome.admitted).toBe(true);
    if (!outcome.admitted) return;

    const leader = rowAt(f.rows, 0);
    await outcome.admission.attach(leader.pid);
    const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as Held[];
    expect(saved).toMatchObject([
      {
        id: outcome.admission.id,
        taskId: "task-off",
        pid: leader.pid,
        state: "running",
        owned: true,
      },
    ]);

    f.rows.splice(0, 1);
    outcome.admission.exited();
    await vi.waitFor(() => expect(f.line.snapshot().runs).toEqual([]));
    expect(JSON.parse(readFileSync(f.stateFile, "utf8"))).toEqual([]);
  });

  it("attach persists Held, exited tracks surviving descendants until full exit, and handles fast-exit race", async () => {
    const f = hostFixture();
    const tight = {
      ...reading,
      cpu: { logicalCpus: 14, idleFraction: 5 / 14 },
      memory: {
        totalBytes: 24 * gib,
        freeBytes: 10 * gib,
        availableBytes: 10 * gib,
        memoryPressure: "normal" as const,
      },
    };
    f.line.observe(tight, f.rows, f.clock.now);

    const first = await f.line.reserveHost("task-1", { cpu: 4, memoryBytes: 2 * gib });
    expect(first.admitted).toBe(true);
    if (!first.admitted) return;
    const leader = rowAt(f.rows, 0);
    const descendant: ProcessReading = {
      ...rowAt(f.rows, 1),
      pid: 9001,
      parent: leader.pid,
      group: leader.pid,
    };
    f.rows.push(descendant);

    await first.admission.attach(leader.pid);
    expect(JSON.parse(readFileSync(f.stateFile, "utf8"))).toMatchObject([
      { id: first.admission.id, pid: leader.pid, started: leader.started, owned: true },
    ]);

    const waiterP = f.line.reserveHost("task-2", { cpu: 4, memoryBytes: 2 * gib });
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-2")?.state).toBe("waiting");

    f.rows[0] = { ...leader, exited: true };
    first.admission.exited();
    await vi.waitFor(() => {
      const run1 = f.line.snapshot().runs.find((r) => r.id === first.admission.id);
      expect(run1?.processesLeft).toBe(1);
    });
    const waiter = await waiterP;
    expect(waiter.admitted).toBe(true);
    if (!waiter.admitted) return;

    f.rows.splice(
      f.rows.findIndex((r) => r.pid === 9001),
      1,
    );
    f.line.observe(tight, f.rows, f.clock.now);
    expect(f.line.snapshot().runs.find((r) => r.id === first.admission.id)).toBeUndefined();

    await waiter.admission.attach(99999);
    expect(f.line.snapshot().runs).toEqual([]);
    expect(JSON.parse(readFileSync(f.stateFile, "utf8"))).toEqual([]);
  });

  it("attach on Windows calls jobs.lead synchronously and persists Held", async () => {
    const leadCalls: number[] = [];
    const jobs: LoadJobs = {
      lead: (pid) => {
        leadCalls.push(pid);
        return `win:${pid}000`;
      },
      adopt: () => true,
    };
    const f = hostFixture({ jobs });
    f.line.observe(reading, f.rows, f.clock.now);

    const outcome = await f.line.reserveHost("task-win", { cpu: 2, memoryBytes: gib });
    expect(outcome.admitted).toBe(true);
    if (!outcome.admitted) return;

    const attachP = outcome.admission.attach(4160);
    expect(leadCalls).toEqual([4160]);
    await attachP;

    const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as Held[];
    expect(saved).toMatchObject([
      { id: outcome.admission.id, pid: 4160, started: "win:4160000", owned: true },
    ]);
  });

  it("LoadRunCalls.cancel cancels a waiting HostReservation cleanly and uses stopLoadGroup for an attached Held", async () => {
    const signals: { group: number; signal: string }[] = [];
    const f = hostFixture({
      stopGroup: (group, signal) => {
        signals.push({ group, signal });
        for (let i = f.rows.length - 1; i >= 0; i--) {
          if (f.rows[i]?.group === group) f.rows.splice(i, 1);
        }
      },
    });
    const tight = {
      ...reading,
      cpu: { logicalCpus: 14, idleFraction: 5 / 14 },
      memory: {
        totalBytes: 24 * gib,
        freeBytes: 10 * gib,
        availableBytes: 10 * gib,
        memoryPressure: "normal" as const,
      },
    };
    f.line.observe(tight, f.rows, f.clock.now);

    const first = await f.line.reserveHost("task-1", { cpu: 4, memoryBytes: 2 * gib });
    expect(first.admitted).toBe(true);
    if (!first.admitted) return;
    const leader = rowAt(f.rows, 0);
    await first.admission.attach(leader.pid);

    const waitingP = f.line.reserveHost("task-2", { cpu: 4, memoryBytes: 2 * gib });
    const waitingRun = f.line.snapshot().runs.find((r) => r.taskId === "task-2");
    expect(waitingRun?.state).toBe("waiting");
    if (!waitingRun) return;

    await expect(f.line.forTask("task-other").cancel(waitingRun.id)).rejects.toThrow("has no run");

    expect(await f.line.forTask("task-2").cancel(waitingRun.id)).toEqual({
      id: waitingRun.id,
      state: "waiting",
      signal: "none",
    });
    expect(await waitingP).toEqual({ admitted: false, reason: "cancelled" });

    expect(await f.line.forTask("task-1").cancel(first.admission.id)).toEqual({
      id: first.admission.id,
      state: "running",
      signal: "TERM",
    });
    expect(signals).toEqual([{ group: leader.pid, signal: "SIGTERM" }]);
    expect(f.line.snapshot().runs).toEqual([]);
  });

  it("LoadRunCalls.cancel waits for an in-flight attach(pid) and stops the spawned process group", async () => {
    const signals: { group: number; signal: string }[] = [];
    let releaseRead!: () => void;
    const paused = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let reads = 0;
    const f = hostFixture({
      processes: async () => {
        reads++;
        if (reads === 1) await paused;
        return f.rows.map((r) => ({ ...r }));
      },
      stopGroup: (group, signal) => {
        signals.push({ group, signal });
        for (let i = f.rows.length - 1; i >= 0; i--) {
          if (f.rows[i]?.group === group) f.rows.splice(i, 1);
        }
      },
    });
    f.line.observe(reading, null, f.clock.now);

    const outcome = await f.line.reserveHost("task-race", { cpu: 2, memoryBytes: gib });
    expect(outcome.admitted).toBe(true);
    if (!outcome.admitted) return;
    const leader = rowAt(f.rows, 0);

    const attachP = outcome.admission.attach(leader.pid);
    await vi.waitFor(() => expect(reads).toBe(1));
    const cancelP = f.line.forTask("task-race").cancel(outcome.admission.id);
    releaseRead();
    await attachP;

    expect(await cancelP).toEqual({
      id: outcome.admission.id,
      state: "running",
      signal: "TERM",
    });
    expect(signals).toEqual([{ group: leader.pid, signal: "SIGTERM" }]);
    expect(f.line.snapshot().runs).toEqual([]);
  });

  it("LoadRunCalls.cancel cleanly cancels an admitted-but-unattached reservation before attach(pid)", async () => {
    const f = hostFixture();
    f.line.observe(reading, f.rows, f.clock.now);

    const outcome = await f.line.reserveHost("task-preattach", { cpu: 2, memoryBytes: gib });
    expect(outcome.admitted).toBe(true);
    if (!outcome.admitted) return;
    expect(outcome.admission.cancelled()).toBe(false);
    expect(f.line.snapshot().runs).toMatchObject([
      { id: outcome.admission.id, taskId: "task-preattach", state: "running" },
    ]);

    expect(await f.line.forTask("task-preattach").cancel(outcome.admission.id)).toEqual({
      id: outcome.admission.id,
      state: "running",
      signal: "none",
    });
    expect(outcome.admission.cancelled()).toBe(true);
    expect(f.line.snapshot().runs).toEqual([]);
    expect(existsSync(f.stateFile)).toBe(false);
  });

  it("reserveHost settles waiting reservation as exceeds-computer when a reading arrives later, and unavailable on dispose", async () => {
    const f = hostFixture();
    const tooBigP = f.line.reserveHost("task-big", { cpu: 1, memoryBytes: 23 * gib });
    const smallP = f.line.reserveHost("task-small", { cpu: 1, memoryBytes: 1 * gib });
    expect(f.line.snapshot().runs).toHaveLength(2);

    f.line.observe(reading, f.rows, f.clock.now);
    expect(await tooBigP).toEqual({ admitted: false, reason: "exceeds-computer" });
    const small = await smallP;
    expect(small.admitted).toBe(true);
    if (small.admitted) small.admission.release("done", "left");

    const f2 = hostFixture();
    const waitP = f2.line.reserveHost("task-wait", { cpu: 1, memoryBytes: gib });
    f2.line.dispose();
    expect(await waitP).toEqual({ admitted: false, reason: "unavailable" });
  });
});
