import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
afterEach(async () => {
  for (const line of lines.splice(0)) {
    line.dispose();
    await line.written();
  }
});

function rowAt(rows: ProcessReading[], index: number): ProcessReading {
  const row = rows[index];
  if (!row) throw new Error("The recorded process identity is missing");
  return row;
}

describe("host admission (checkDemand and reserveHost)", () => {
  const gib = 1024 ** 3;
  const readingWith = (idleCpus: number, freeGib: number) => ({
    ...reading,
    cpu: { logicalCpus: 14, idleFraction: idleCpus / 14 },
    memory: {
      totalBytes: 24 * gib,
      freeBytes: freeGib * gib,
      availableBytes: freeGib * gib,
      memoryPressure: "normal" as const,
    },
  });
  const tightReading = readingWith(5, 10);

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
      admit: async (taskId: string, cpu: number, memGib: number) => {
        const out = await line.reserveHost(taskId, { cpu, memoryBytes: memGib * gib });
        expect(out.admitted).toBe(true);
        if (!out.admitted) throw new Error(`expected ${taskId} to admit`);
        return out.admission;
      },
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

    const normal = readingWith(10, 10);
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
    f.line.observe(readingWith(10, 12), f.rows, f.clock.now);

    const first = await f.admit("task-1", 6, 6);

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

    first.release("done", "left");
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
    f.line.observe(tightReading, f.rows, f.clock.now);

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

    const first = await f.admit("task-1", 4, 2);
    expect(existsSync(f.stateFile)).toBe(false);
    expect(f.line.active).toBe(true);
    expect(f.line.holdsRun()).toBe(true);
    expect(f.line.taskIds()).toEqual(["task-1"]);
    expect(f.line.snapshot().runs).toMatchObject([
      { id: first.id, taskId: "task-1", state: "running" },
    ]);

    const abort2 = new AbortController();
    const secondP = f.line.reserveHost("task-2", { cpu: 4, memoryBytes: 2 * gib }, abort2.signal);
    expect(f.line.taskIds()).toEqual(["task-1", "task-2"]);
    expect(f.line.snapshot().runs).toMatchObject([
      { id: first.id, state: "running" },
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
    first.release("revalidation failed", "left");
    first.release("duplicate release is a no-op", "left");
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
    const adm = await f.admit("task-off", 8, 8);

    const leader = rowAt(f.rows, 0);
    await adm.attach(leader.pid);
    const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as Held[];
    expect(saved).toMatchObject([
      { id: adm.id, taskId: "task-off", pid: leader.pid, state: "running", owned: true },
    ]);

    f.rows.splice(0, 1);
    adm.exited();
    await vi.waitFor(() => expect(f.line.snapshot().runs).toEqual([]));
    await f.line.written();
    expect(JSON.parse(readFileSync(f.stateFile, "utf8"))).toEqual([]);
  });

  it("attach persists Held, exited tracks surviving descendants until full exit, and handles fast-exit race", async () => {
    const f = hostFixture();
    f.line.observe(tightReading, f.rows, f.clock.now);

    const first = await f.admit("task-1", 4, 2);
    const leader = rowAt(f.rows, 0);
    f.rows.push({ ...rowAt(f.rows, 1), pid: 9001, parent: leader.pid, group: leader.pid });

    await first.attach(leader.pid);
    expect(JSON.parse(readFileSync(f.stateFile, "utf8"))).toMatchObject([
      { id: first.id, pid: leader.pid, started: leader.started, owned: true },
    ]);

    const waiterP = f.line.reserveHost("task-2", { cpu: 4, memoryBytes: 2 * gib });
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-2")?.state).toBe("waiting");

    f.rows[0] = { ...leader, exited: true };
    first.exited();
    await vi.waitFor(() => {
      expect(f.line.snapshot().runs.find((r) => r.id === first.id)?.processesLeft).toBe(1);
    });
    const waiter = await waiterP;
    expect(waiter.admitted).toBe(true);
    if (!waiter.admitted) return;

    f.rows.splice(
      f.rows.findIndex((r) => r.pid === 9001),
      1,
    );
    f.line.observe(tightReading, f.rows, f.clock.now);
    expect(f.line.snapshot().runs.find((r) => r.id === first.id)).toBeUndefined();

    await waiter.admission.attach(99999);
    await f.line.written();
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

    const adm = await f.admit("task-win", 2, 1);
    const attachP = adm.attach(4160);
    expect(leadCalls).toEqual([4160]);
    await attachP;

    const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as Held[];
    expect(saved).toMatchObject([{ id: adm.id, pid: 4160, started: "win:4160000", owned: true }]);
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
    f.line.observe(tightReading, f.rows, f.clock.now);

    const first = await f.admit("task-1", 4, 2);
    const leader = rowAt(f.rows, 0);
    await first.attach(leader.pid);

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

    expect(await f.line.forTask("task-1").cancel(first.id)).toEqual({
      id: first.id,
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

    const adm = await f.admit("task-race", 2, 1);
    const leader = rowAt(f.rows, 0);
    const attachP = adm.attach(leader.pid);
    await vi.waitFor(() => expect(reads).toBe(1));
    const cancelP = f.line.forTask("task-race").cancel(adm.id);
    releaseRead();
    await attachP;

    expect(await cancelP).toEqual({ id: adm.id, state: "running", signal: "TERM" });
    expect(signals).toEqual([{ group: leader.pid, signal: "SIGTERM" }]);
    expect(f.line.snapshot().runs).toEqual([]);
  });

  it("LoadRunCalls.cancel cleanly cancels an admitted-but-unattached reservation before attach(pid)", async () => {
    const f = hostFixture();
    f.line.observe(reading, f.rows, f.clock.now);

    const adm = await f.admit("task-preattach", 2, 1);
    expect(adm.cancelled()).toBe(false);
    expect(f.line.snapshot().runs).toMatchObject([
      { id: adm.id, taskId: "task-preattach", state: "running" },
    ]);

    expect(await f.line.forTask("task-preattach").cancel(adm.id)).toEqual({
      id: adm.id,
      state: "running",
      signal: "none",
    });
    expect(adm.cancelled()).toBe(true);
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

  it("returning run moved ahead by rejoinBehind updates ahead and starts before later holds and reservations", async () => {
    const f = hostFixture();
    const pid = (n: number): ProcessReading => ({
      ...rowAt(f.rows, 0),
      pid: n,
      parent: 1,
      group: n,
      started: `Tue Oct 27 11:03:${n} 2026`,
    });
    f.rows.push(pid(201), pid(202), pid(203));
    f.clock.now = 10_000;
    f.line.observe(tightReading, f.rows, f.clock.now);

    // Blocking running hold
    const blocker = await f.line.reserveHost("task-block", { cpu: 4, memoryBytes: 2 * gib });
    expect(blocker.admitted).toBe(true);
    if (!blocker.admitted) return;

    // Waiter A joins at 12_000, reservation R at 13_000, waiter B at 14_000.
    f.clock.now = 12_000;
    const claimA = await f.line
      .forTask("task-a")
      .claim({ pid: 201, demand: { cpu: 4, memoryBytes: 2 * gib } });
    expect(claimA).toMatchObject({ state: "waiting", ahead: 0 });
    f.clock.now = 13_000;
    const resP = f.line.reserveHost("task-r", { cpu: 4, memoryBytes: 2 * gib });
    f.clock.now = 14_000;
    const claimB = await f.line
      .forTask("task-b")
      .claim({ pid: 202, demand: { cpu: 4, memoryBytes: 2 * gib } });
    expect(claimB).toMatchObject({ state: "waiting", ahead: 2 });

    // Deliver a moved place for task-b with join time 11_000 (ahead of both A and R).
    f.clock.now = 15_000;
    f.line.takePlaces([
      {
        id: "place-b",
        taskId: "task-b",
        demand: { cpu: 4, memoryBytes: 2 * gib },
        waitedMs: 4_000,
      },
    ]);
    const snap = f.line.snapshot().runs;
    expect(snap.find((r) => r.taskId === "task-b")?.ahead).toBe(0);
    expect(snap.find((r) => r.taskId === "task-a")?.ahead).toBe(1);
    expect(snap.find((r) => r.taskId === "task-r")?.ahead).toBe(2);

    // Releasing the blocker starts task-b first while A and R stay waiting.
    blocker.admission.release("done", "left");
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-b")?.state).toBe("running");
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-a")?.state).toBe("waiting");
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-r")?.state).toBe("waiting");

    // Also verify a kept-place claim via LoadClaims beats an earlier-arrived reservation whose join is later.
    f.clock.now = 16_000;
    f.line.takePlaces([
      {
        id: "place-c",
        taskId: "task-c",
        demand: { cpu: 4, memoryBytes: 2 * gib },
        waitedMs: 5_500,
      },
    ]);
    const claimC = await f.line
      .forTask("task-c")
      .claim({ pid: 203, demand: { cpu: 4, memoryBytes: 2 * gib } });
    expect(claimC).toMatchObject({ state: "waiting", ahead: 0 });
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-r")?.ahead).toBe(2);

    f.line.dispose();
    expect(await resP).toEqual({ admitted: false, reason: "unavailable" });
  });

  it("attach after unreadable process table saves startedUnknownBefore, fills real start, and ignores/never signals a reused PID after restart", async () => {
    let readable = false;
    const f = hostFixture({
      processes: async () => (readable ? f.rows.map((r) => ({ ...r })) : null),
    });
    const leader = rowAt(f.rows, 0);
    const attachAt = (leader.bornMs ?? Date.parse(leader.started)) + 500;
    f.clock.now = attachAt;
    f.line.observe(reading, null, f.clock.now);
    const outcome = await f.line.reserveHost("task-unread", { cpu: 2, memoryBytes: gib });
    expect(outcome.admitted).toBe(true);
    if (!outcome.admitted) return;

    await outcome.admission.attach(leader.pid);
    await f.line.written();
    const savedBefore = JSON.parse(readFileSync(f.stateFile, "utf8")) as Held[];
    expect(savedBefore).toMatchObject([
      { id: outcome.admission.id, pid: leader.pid, startedUnknownBefore: attachAt },
    ]);

    // After restart, a reused PID born later is neither signalled on cancel nor adopted on observe.
    const reused: ProcessReading = {
      ...leader,
      started: "Tue Oct 27 11:03:46 2026",
      bornMs: attachAt + 10_000,
    };
    const signals: number[] = [];
    const restartedFile = join(f.dir, "restarted-holds.json");
    writeFileSync(restartedFile, JSON.stringify(savedBefore));
    const restartedCancel = new LoadLine({
      stateFile: restartedFile,
      now: () => attachAt + 11_000,
      wallClock: () => attachAt + 11_000,
      processes: async () => [reused],
      stopGroup: (group) => signals.push(group),
    });
    lines.push(restartedCancel);
    expect(await restartedCancel.forTask("task-unread").cancel(outcome.admission.id)).toEqual({
      id: outcome.admission.id,
      state: "running",
      signal: "none",
    });
    expect(signals).toEqual([]);
    restartedCancel.dispose();
    await restartedCancel.written();

    writeFileSync(restartedFile, JSON.stringify(savedBefore));
    const restartedObserve = new LoadLine({
      stateFile: restartedFile,
      now: () => attachAt + 11_000,
      wallClock: () => attachAt + 11_000,
      processes: async () => [reused],
    });
    lines.push(restartedObserve);
    restartedObserve.observe(reading, [reused], attachAt + 11_000);
    expect(restartedObserve.snapshot().runs).toEqual([]);
    restartedObserve.dispose();
    await restartedObserve.written();

    // Meanwhile the original process (born before attachAt) IS adopted on the first readable table.
    readable = true;
    f.clock.now += 100;
    f.line.observe(reading, f.rows, f.clock.now);
    await f.line.written();
    expect(f.line.snapshot().runs).toMatchObject([
      { id: outcome.admission.id, taskId: "task-unread", state: "running" },
    ]);
    const saved = JSON.parse(readFileSync(f.stateFile, "utf8")) as Held[];
    expect(saved).toMatchObject([
      { id: outcome.admission.id, pid: leader.pid, started: leader.started },
    ]);
    expect(saved[0]?.startedUnknownBefore).toBeUndefined();
  });

  it("attach keeps a running program counted across a failed save (and when already failed) until recovery", async () => {
    const f = hostFixture();
    f.line.observe(tightReading, f.rows, f.clock.now);
    const first = await f.line.reserveHost("task-save-fail", { cpu: 2, memoryBytes: gib });
    const second = await f.line.reserveHost("task-already-failed", { cpu: 2, memoryBytes: gib });
    expect(first.admitted && second.admitted).toBe(true);
    if (!first.admitted || !second.admitted) return;

    // Block atomic save: first attach triggers failure, second attaches while already failed.
    const blockerPath = `${f.stateFile}.new`;
    mkdirSync(blockerPath);
    await first.admission.attach(rowAt(f.rows, 0).pid);
    expect(f.line.stoppedBy()).toBeDefined();
    await second.admission.attach(rowAt(f.rows, 1).pid);

    // Restore writability and trigger recovery; both running holds persist and count against capacity.
    rmSync(blockerPath, { recursive: true, force: true });
    f.line.reconsider();
    await f.line.written();
    expect(f.line.stoppedBy()).toBeUndefined();
    expect(f.line.snapshot().runs.map((r) => r.taskId)).toEqual([
      "task-save-fail",
      "task-already-failed",
    ]);
    expect(JSON.parse(readFileSync(f.stateFile, "utf8"))).toHaveLength(2);
    expect(f.line.checkDemand("task-next", { cpu: 4, memoryBytes: 2 * gib })).toMatchObject({
      admit: true,
      status: "would-wait",
      reason: "capacity",
    });
  });

  it.each([
    {
      name: "POSIX non-leader process group",
      error: "does not lead its own process group",
      run: async () => {
        const f = hostFixture();
        f.rows.push({ ...rowAt(f.rows, 0), pid: 500, parent: 400, group: 400 });
        f.line.observe(reading, f.rows, f.clock.now);
        const adm = await f.admit("t-attach", 2, 1);
        return { f, attach: () => adm.attach(500) };
      },
    },
    {
      name: "Windows lead fails twice for living process",
      error: "could not be attached to a Windows job",
      run: async () => {
        const f = hostFixture({ jobs: { lead: () => undefined, adopt: () => false } });
        f.line.observe(reading, f.rows, f.clock.now);
        const adm = await f.admit("t-attach", 2, 1);
        return { f, attach: () => adm.attach(rowAt(f.rows, 0).pid) };
      },
    },
    {
      name: "POSIX unreadable table with no matching group",
      error: "no process group",
      run: async () => {
        const f = hostFixture({ processes: async () => null, groupExists: () => false });
        f.line.observe(reading, null, f.clock.now);
        const adm = await f.admit("t-attach", 2, 1);
        return { f, attach: () => adm.attach(500) };
      },
    },
    {
      name: "reservation cancelled between spawn and attach",
      error: "cancelled or released before attach",
      run: async () => {
        const f = hostFixture();
        f.line.observe(reading, f.rows, f.clock.now);
        const adm = await f.admit("t-attach", 2, 1);
        await f.line.forTask("t-attach").cancel(adm.id);
        return { f, attach: () => adm.attach(rowAt(f.rows, 0).pid) };
      },
    },
  ])("attach rejects when program may still run uncounted: $name", async ({ error, run }) => {
    const { f, attach } = await run();
    await expect(attach()).rejects.toThrow(error);
    expect(f.line.snapshot().runs).toEqual([]);
    expect(existsSync(f.stateFile)).toBe(false);
  });

  it("attach resolves when already exited, and cancel gives its own answer when in-flight attach rejects", async () => {
    const fEnded = hostFixture({ processes: async () => null, groupExists: () => false });
    fEnded.line.observe(reading, null, fEnded.clock.now);
    const admEnded = await fEnded.admit("t-ended", 2, 1);
    admEnded.exited();
    await expect(admEnded.attach(500)).resolves.toBeUndefined();

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let reads = 0;
    const f = hostFixture({
      processes: async () => {
        reads++;
        if (reads === 1) await gate;
        return [{ ...rowAt(f.rows, 0), pid: 500, parent: 400, group: 400 }];
      },
    });
    f.line.observe(reading, null, f.clock.now);
    const adm = await f.admit("t-race", 2, 1);
    const attachP = adm.attach(500);
    await vi.waitFor(() => expect(reads).toBe(1));
    const cancelP = f.line.forTask("t-race").cancel(adm.id);
    release();
    await expect(attachP).rejects.toThrow("does not lead its own process group");
    await expect(cancelP).rejects.toThrow("has no run");
  });

  it("checkDemand returns ready when only disk-held runs sit ahead and a lower-priority run waits behind", async () => {
    const prio: Record<string, number> = { "task-disk": 0, "task-normal": 2, "task-low": 3 };
    const f = hostFixture({ priority: (taskId) => prio[taskId] });
    f.line.observe(readingWith(10, 12), f.rows, f.clock.now);
    const blocker = await f.admit("task-run", 5, 2);
    f.line.observeDisk({
      volumes: [
        { freeBytes: 5 * gib, work: false, tasks: ["task-run", "task-disk"] },
        { freeBytes: 50 * gib, work: true, tasks: ["task-normal", "task-low"] },
      ],
    });
    const diskP = f.line.reserveHost("task-disk", { cpu: 1, memoryBytes: gib });
    const lowP = f.line.reserveHost("task-low", { cpu: 4, memoryBytes: gib });
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-disk")?.state).toBe("waiting");
    expect(f.line.snapshot().runs.find((r) => r.taskId === "task-low")?.state).toBe("waiting");
    expect(f.line.checkDemand("task-normal", { cpu: 1, memoryBytes: gib })).toEqual({
      admit: true,
      status: "ready",
    });
    const normal = await f.admit("task-normal", 1, 1);
    normal.release("done", "left");
    blocker.release("done", "left");
    f.line.dispose();
    await Promise.all([diskP, lowP]);
  });

  it("notifies listeners with the host reservation marked running when a regular run and reservation start together", async () => {
    const seen: { id: string; state: string }[][] = [];
    const f = hostFixture({
      changed: () => seen.push(f.line.snapshot().runs.map((r) => ({ id: r.id, state: r.state }))),
    });
    const leader = rowAt(f.rows, 0);
    // Start unread so both wait, then deliver a reading with room for both.
    const claim = await f.line
      .forTask("task-reg")
      .claim({ pid: leader.pid, demand: { cpu: 2, memoryBytes: gib } });
    expect(claim.state).toBe("waiting");
    const resP = f.line.reserveHost("task-host", { cpu: 2, memoryBytes: gib });
    seen.length = 0;

    f.line.observe(
      { ...reading, cpu: { logicalCpus: 14, idleFraction: 10 / 14 } },
      f.rows,
      f.clock.now,
    );
    const res = await resP;
    expect(res.admitted).toBe(true);
    if (!res.admitted) return;
    expect(seen.at(-1)).toEqual([
      { id: claim.id, state: "running" },
      { id: res.admission.id, state: "running" },
    ]);
    res.admission.release("done", "left");
  });
});
