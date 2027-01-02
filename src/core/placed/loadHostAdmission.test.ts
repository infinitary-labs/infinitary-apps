import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RESOURCE_MAX_AGE_MS, type ResourceObservation } from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { JOURNAL_FILE, type LoadJobs, LoadLine } from "./loadLine";
import type { Held } from "./loadRunCalls";
import { type ProcessReading, processesFromPs } from "./processResources";

const gib = 1024 ** 3;
const dem = (cpu: number, memGib: number) => ({ cpu, memoryBytes: memGib * gib });
const refused = (reason: string) => ({ admitted: false, reason });
const waitStatus = (reason: string, ahead: number, extra?: Record<string, unknown>) => ({
  admit: true,
  status: "would-wait",
  reason,
  ahead,
  ...extra,
});
const cancelResult = (id: string, state: string, signal = "none") => ({ id, state, signal });
const unwrapAdmitted = (out: Awaited<ReturnType<LoadLine["reserveHost"]>>) => {
  expect(out.admitted).toBe(true);
  if (!out.admitted) throw new Error("expected reservation to admit");
  return out.admission;
};
const identities =
  processesFromPs(`  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026
  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026
`) ?? [];

const readingWith = (
  idleCpus: number,
  freeGib: number,
  memoryPressure: "normal" | "warning" = "normal",
): Extract<ResourceObservation, { status: "sampled" }> => ({
  epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 14, idleFraction: idleCpus / 14 },
  memory: {
    totalBytes: 24 * gib,
    freeBytes: freeGib * gib,
    availableBytes: freeGib * gib,
    memoryPressure,
  },
});
const reading = readingWith(0, 16);
const tightReading = readingWith(5, 10);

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
  function hostFixture(extra?: Partial<ConstructorParameters<typeof LoadLine>[0]>) {
    const dir = scratchDir("host-admission-");
    const stateFile = join(dir, "holds.json");
    const rows: ProcessReading[] = identities.map((row) => ({ ...row }));
    const clock = { now: 1_000 };
    const moving = new Set<string>();
    const overridden = new Set<string>();
    const signals: { group: number; signal: string }[] = [];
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
      stopGroup: (group, signal) => {
        signals.push({ group, signal });
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i]?.group === group) rows.splice(i, 1);
        }
      },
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
      signals,
      line,
      setScheduler: (on: boolean) => {
        schedulerOn = on;
      },
      observe: (obs = reading, procs: ProcessReading[] | null = rows) =>
        line.observe(obs, procs, clock.now),
      check: (taskId: string, cpu: number, memGib: number) =>
        line.checkDemand(taskId, dem(cpu, memGib)),
      reserve: (taskId: string, cpu: number, memGib: number, signal?: AbortSignal) =>
        line.reserveHost(taskId, dem(cpu, memGib), signal),
      claim: (taskId: string, pid: number, cpu: number, memGib: number) =>
        line.forTask(taskId).claim({ pid, demand: dem(cpu, memGib) }),
      cancel: (taskId: string, id: string) => line.forTask(taskId).cancel(id),
      runs: () => line.snapshot().runs,
      saved: () => JSON.parse(readFileSync(stateFile, "utf8")) as Held[],
      runOf: (taskId: string) => line.snapshot().runs.find((r) => r.taskId === taskId),
      admit: async (taskId: string, cpu: number, memGib: number) =>
        unwrapAdmitted(await line.reserveHost(taskId, dem(cpu, memGib))),
    };
  }

  function pausedProcesses(after: () => ProcessReading[]) {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let reads = 0;
    return {
      release: () => release(),
      reads: () => reads,
      processes: async () => {
        reads++;
        if (reads === 1) await gate;
        return after();
      },
    };
  }

  it("checkDemand reports every status purely without mutating state, holds.json, or journal", async () => {
    const f = hostFixture();
    expect(f.check("task-a", 2, 1)).toEqual({ admit: true, status: "readings-unavailable" });
    f.moving.add("task-a");
    expect(f.check("task-a", 2, 1)).toEqual({ admit: false, status: "moving" });
    f.moving.delete("task-a");

    f.setScheduler(false);
    expect(f.check("task-a", 100, 100)).toEqual({ admit: true, status: "ready" });
    f.setScheduler(true);

    f.observe(readingWith(0, 16, "warning"));
    expect(f.check("task-a", 2, 1)).toEqual({
      admit: true,
      status: "pressure",
      pressure: "warning",
    });

    const normal = readingWith(10, 10);
    f.observe(normal);
    expect(f.check("task-a", 2, 1)).toEqual({ admit: true, status: "ready" });

    const maxMemoryBytes = Math.floor(24 * gib * 0.9);
    const overMax = { cpu: 1, memoryBytes: maxMemoryBytes + 1 };
    expect(f.line.checkDemand("task-a", overMax)).toEqual({
      admit: false,
      status: "exceeds-computer",
      maxMemoryBytes,
    });
    f.overridden.add("task-a");
    expect(f.line.checkDemand("task-a", overMax)).toEqual({ admit: true, status: "ready" });
    f.overridden.delete("task-a");

    f.clock.now += RESOURCE_MAX_AGE_MS + 1;
    expect(f.check("task-a", 2, 1)).toEqual({ admit: true, status: "readings-unavailable" });
    f.observe(normal);

    expect(existsSync(f.stateFile)).toBe(false);
    expect(f.line.active).toBe(false);
    expect(f.runs()).toEqual([]);
    await f.line.journalLog.written();
    expect(existsSync(join(f.dir, JOURNAL_FILE))).toBe(false);

    f.line.dispose();
    expect(f.check("task-a", 2, 1)).toEqual({ admit: false, status: "unavailable" });
  });

  it("checkDemand reports would-wait for capacity, line, and disk across active host reservations", async () => {
    const f = hostFixture();
    f.observe(readingWith(10, 12));
    const first = await f.admit("task-1", 6, 6);

    expect(f.check("task-2", 4, 1)).toEqual(
      waitStatus("capacity", 0, { free: { cpu: 2, memoryBytes: expect.any(Number) } }),
    );
    const secondPromise = f.reserve("task-2", 4, 1);
    expect(f.check("task-3", 4, 1)).toEqual(waitStatus("line", 1));

    f.line.observeDisk({
      volumes: [{ freeBytes: 5 * gib, work: true, tasks: ["task-1", "task-3"] }],
    });
    expect(f.check("task-3", 1, 1)).toEqual(waitStatus("disk", 1));

    first.release("done", "left");
    unwrapAdmitted(await secondPromise).release("done", "left");
  });

  it("checkDemand returns unavailable when holds.json is unreadable", () => {
    const stateFile = join(scratchDir("host-unreadable-"), "holds.json");
    writeFileSync(stateFile, "{not json");
    const line = new LoadLine({ stateFile });
    lines.push(line);
    expect(line.checkDemand("task-a", dem(1, 1))).toEqual({ admit: false, status: "unavailable" });
  });

  it("reserveHost never persists pre-attach, queues and admits on release, and handles cancel/moving/exceeds/scheduler-off", async () => {
    const f = hostFixture();
    f.observe(tightReading);

    const preAborted = new AbortController();
    preAborted.abort();
    expect(await f.reserve("task-a", 1, 1, preAborted.signal)).toEqual(refused("cancelled"));
    f.moving.add("task-moving");
    expect(await f.reserve("task-moving", 1, 1)).toEqual(refused("moving"));
    f.moving.delete("task-moving");
    expect(await f.reserve("task-big", 1, 23)).toEqual(refused("exceeds-computer"));

    const first = await f.admit("task-1", 4, 2);
    expect(existsSync(f.stateFile)).toBe(false);
    expect(f.line.active).toBe(true);
    expect(f.line.holdsRun()).toBe(true);
    expect(f.line.taskIds()).toEqual(["task-1"]);
    expect(f.runs()).toMatchObject([{ id: first.id, taskId: "task-1", state: "running" }]);

    const abort2 = new AbortController();
    const secondP = f.reserve("task-2", 4, 2, abort2.signal);
    expect(f.line.taskIds()).toEqual(["task-1", "task-2"]);
    expect(f.runs()).toMatchObject([
      { id: first.id, state: "running" },
      { taskId: "task-2", state: "waiting" },
    ]);
    abort2.abort();
    expect(await secondP).toEqual(refused("cancelled"));
    expect(f.line.taskIds()).toEqual(["task-1"]);

    const thirdP = f.reserve("task-3", 4, 2);
    f.moving.add("task-3");
    f.line.reconsider();
    expect(await thirdP).toEqual(refused("moving"));
    f.moving.delete("task-3");

    const fourthP = f.reserve("task-4", 4, 2);
    first.release("revalidation failed", "left");
    first.release("duplicate release is a no-op", "left");
    unwrapAdmitted(await fourthP).release("done", "left");
    expect(f.line.active).toBe(false);
    expect(existsSync(f.stateFile)).toBe(false);
  });

  it("reserveHost with scheduler off admits immediately and still accounts for attached process", async () => {
    const f = hostFixture();
    f.setScheduler(false);
    const adm = await f.admit("task-off", 8, 8);
    const leader = rowAt(f.rows, 0);
    await adm.attach(leader.pid);
    expect(f.saved()).toMatchObject([
      { id: adm.id, taskId: "task-off", pid: leader.pid, state: "running", owned: true },
    ]);

    f.rows.splice(0, 1);
    adm.exited();
    await vi.waitFor(() => expect(f.runs()).toEqual([]));
    await f.line.written();
    expect(f.saved()).toEqual([]);
  });

  it("attach persists Held, exited tracks surviving descendants until full exit, and handles fast-exit race", async () => {
    const f = hostFixture();
    f.observe(tightReading);
    const first = await f.admit("task-1", 4, 2);
    const leader = rowAt(f.rows, 0);
    f.rows.push({ ...rowAt(f.rows, 1), pid: 9001, parent: leader.pid, group: leader.pid });

    await first.attach(leader.pid);
    expect(f.saved()).toMatchObject([
      { id: first.id, pid: leader.pid, started: leader.started, owned: true },
    ]);

    const waiterP = f.reserve("task-2", 4, 2);
    expect(f.runOf("task-2")?.state).toBe("waiting");

    f.rows[0] = { ...leader, exited: true };
    first.exited();
    await vi.waitFor(() => expect(f.runOf("task-1")?.processesLeft).toBe(1));
    const waiter = unwrapAdmitted(await waiterP);

    f.rows.splice(
      f.rows.findIndex((r) => r.pid === 9001),
      1,
    );
    f.observe(tightReading);
    expect(f.runOf("task-1")).toBeUndefined();

    await waiter.attach(99999);
    await f.line.written();
    expect(f.runs()).toEqual([]);
    expect(f.saved()).toEqual([]);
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
    f.observe();
    const adm = await f.admit("task-win", 2, 1);
    const attachP = adm.attach(4160);
    expect(leadCalls).toEqual([4160]);
    await attachP;
    expect(f.saved()).toMatchObject([
      { id: adm.id, pid: 4160, started: "win:4160000", owned: true },
    ]);
  });

  it("LoadRunCalls.cancel cancels a waiting HostReservation cleanly and uses stopLoadGroup for an attached Held", async () => {
    const f = hostFixture();
    f.observe(tightReading);
    const first = await f.admit("task-1", 4, 2);
    const leader = rowAt(f.rows, 0);
    await first.attach(leader.pid);

    const waitingP = f.reserve("task-2", 4, 2);
    const waitingRun = f.runOf("task-2");
    expect(waitingRun?.state).toBe("waiting");
    if (!waitingRun) return;

    await expect(f.cancel("task-other", waitingRun.id)).rejects.toThrow("has no run");
    expect(await f.cancel("task-2", waitingRun.id)).toEqual(cancelResult(waitingRun.id, "waiting"));
    expect(await waitingP).toEqual(refused("cancelled"));

    expect(await f.cancel("task-1", first.id)).toEqual(cancelResult(first.id, "running", "TERM"));
    expect(f.signals).toEqual([{ group: leader.pid, signal: "SIGTERM" }]);
    expect(f.runs()).toEqual([]);
  });

  it("LoadRunCalls.cancel waits for an in-flight attach(pid) and stops the spawned process group", async () => {
    const paused = pausedProcesses(() => f.rows.map((r) => ({ ...r })));
    const f = hostFixture({ processes: paused.processes });
    f.observe(reading, null);

    const adm = await f.admit("task-race", 2, 1);
    const leader = rowAt(f.rows, 0);
    const attachP = adm.attach(leader.pid);
    await vi.waitFor(() => expect(paused.reads()).toBe(1));
    const cancelP = f.cancel("task-race", adm.id);
    paused.release();
    await attachP;

    expect(await cancelP).toEqual({ id: adm.id, state: "running", signal: "TERM" });
    expect(f.signals).toEqual([{ group: leader.pid, signal: "SIGTERM" }]);
    expect(f.runs()).toEqual([]);
  });

  it("LoadRunCalls.cancel cleanly cancels an admitted-but-unattached reservation before attach(pid)", async () => {
    const f = hostFixture();
    f.observe();
    const adm = await f.admit("task-preattach", 2, 1);
    expect(adm.cancelled()).toBe(false);
    expect(f.runs()).toMatchObject([{ id: adm.id, taskId: "task-preattach", state: "running" }]);

    expect(await f.cancel("task-preattach", adm.id)).toEqual(cancelResult(adm.id, "running"));
    expect(adm.cancelled()).toBe(true);
    expect(f.runs()).toEqual([]);
    expect(existsSync(f.stateFile)).toBe(false);
  });

  it("reserveHost settles waiting reservation as exceeds-computer when a reading arrives later, and unavailable on dispose", async () => {
    const f = hostFixture();
    const tooBigP = f.reserve("task-big", 1, 23);
    const smallP = f.reserve("task-small", 1, 1);
    expect(f.runs()).toHaveLength(2);

    f.observe();
    expect(await tooBigP).toEqual(refused("exceeds-computer"));
    unwrapAdmitted(await smallP).release("done", "left");

    const f2 = hostFixture();
    const waitP = f2.reserve("task-wait", 1, 1);
    f2.line.dispose();
    expect(await waitP).toEqual(refused("unavailable"));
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
    f.observe(tightReading);
    const blocker = await f.admit("task-block", 4, 2);

    // Waiter A joins at 12_000, reservation R at 13_000, waiter B at 14_000.
    f.clock.now = 12_000;
    expect(await f.claim("task-a", 201, 4, 2)).toMatchObject({ state: "waiting", ahead: 0 });
    f.clock.now = 13_000;
    const resP = f.reserve("task-r", 4, 2);
    f.clock.now = 14_000;
    expect(await f.claim("task-b", 202, 4, 2)).toMatchObject({ state: "waiting", ahead: 2 });

    // Deliver a moved place for task-b with join time 11_000 (ahead of both A and R).
    f.clock.now = 15_000;
    f.line.takePlaces([{ id: "place-b", taskId: "task-b", demand: dem(4, 2), waitedMs: 4_000 }]);
    expect([f.runOf("task-b")?.ahead, f.runOf("task-a")?.ahead, f.runOf("task-r")?.ahead]).toEqual([
      0, 1, 2,
    ]);

    // Releasing the blocker starts task-b first while A and R stay waiting.
    blocker.release("done", "left");
    expect([f.runOf("task-b")?.state, f.runOf("task-a")?.state, f.runOf("task-r")?.state]).toEqual([
      "running",
      "waiting",
      "waiting",
    ]);

    // Also verify a kept-place claim via LoadClaims beats an earlier-arrived reservation whose join is later.
    f.clock.now = 16_000;
    f.line.takePlaces([{ id: "place-c", taskId: "task-c", demand: dem(4, 2), waitedMs: 5_500 }]);
    expect(await f.claim("task-c", 203, 4, 2)).toMatchObject({ state: "waiting", ahead: 0 });
    expect(f.runOf("task-r")?.ahead).toBe(2);

    f.line.dispose();
    expect(await resP).toEqual(refused("unavailable"));
  });

  it("attach after unreadable process table saves startedUnknownBefore, fills real start, and ignores/never signals a reused PID after restart", async () => {
    let readable = false;
    const f = hostFixture({
      processes: async () => (readable ? f.rows.map((r) => ({ ...r })) : null),
    });
    const leader = rowAt(f.rows, 0);
    const attachAt = (leader.bornMs ?? Date.parse(leader.started)) + 500;
    f.clock.now = attachAt;
    f.observe(reading, null);
    const adm = await f.admit("task-unread", 2, 1);

    await adm.attach(leader.pid);
    await f.line.written();
    const savedBefore = f.saved();
    expect(savedBefore).toMatchObject([
      { id: adm.id, pid: leader.pid, startedUnknownBefore: attachAt },
    ]);

    // After restart, a reused PID born later is neither signalled on cancel nor adopted on observe.
    const reused: ProcessReading = {
      ...leader,
      started: "Tue Oct 27 11:03:46 2026",
      bornMs: attachAt + 10_000,
    };
    const restartedFile = join(f.dir, "restarted-holds.json");
    const openRestarted = (stopGroup?: (group: number) => void) => {
      writeFileSync(restartedFile, JSON.stringify(savedBefore));
      const l = new LoadLine({
        stateFile: restartedFile,
        now: () => attachAt + 11_000,
        wallClock: () => attachAt + 11_000,
        processes: async () => [reused],
        stopGroup,
      });
      lines.push(l);
      return l;
    };
    const signals: number[] = [];
    const restartedCancel = openRestarted((group) => signals.push(group));
    expect(await restartedCancel.forTask("task-unread").cancel(adm.id)).toEqual(
      cancelResult(adm.id, "running"),
    );
    expect(signals).toEqual([]);
    restartedCancel.dispose();
    await restartedCancel.written();

    const restartedObserve = openRestarted();
    restartedObserve.observe(reading, [reused], attachAt + 11_000);
    expect(restartedObserve.snapshot().runs).toEqual([]);
    restartedObserve.dispose();
    await restartedObserve.written();

    // Meanwhile the original process (born before attachAt) IS adopted on the first readable table.
    readable = true;
    f.clock.now += 100;
    f.observe();
    await f.line.written();
    expect(f.runs()).toMatchObject([{ id: adm.id, taskId: "task-unread", state: "running" }]);
    const saved = f.saved();
    expect(saved).toMatchObject([{ id: adm.id, pid: leader.pid, started: leader.started }]);
    expect(saved[0]?.startedUnknownBefore).toBeUndefined();
  });

  it("attach keeps a running program counted across a failed save (and when already failed) until recovery", async () => {
    const f = hostFixture();
    f.observe(tightReading);
    const first = await f.admit("task-save-fail", 2, 1);
    const second = await f.admit("task-already-failed", 2, 1);

    // Block atomic save: first attach triggers failure, second attaches while already failed.
    const blockerPath = `${f.stateFile}.new`;
    mkdirSync(blockerPath);
    await first.attach(rowAt(f.rows, 0).pid);
    expect(f.line.stoppedBy()).toBeDefined();
    await second.attach(rowAt(f.rows, 1).pid);

    // Restore writability and trigger recovery; both running holds persist and count against capacity.
    rmSync(blockerPath, { recursive: true, force: true });
    f.line.reconsider();
    await f.line.written();
    expect(f.line.stoppedBy()).toBeUndefined();
    expect(f.runs().map((r) => r.taskId)).toEqual(["task-save-fail", "task-already-failed"]);
    expect(f.saved()).toHaveLength(2);
    expect(f.check("task-next", 4, 2)).toMatchObject({
      admit: true,
      status: "would-wait",
      reason: "capacity",
    });
  });

  it.each([
    {
      name: "POSIX non-leader process group",
      error: "does not lead its own process group",
      pid: 500,
      nonLeader: true,
    },
    {
      name: "Windows lead fails twice for living process",
      error: "could not be attached to a Windows job",
      extra: { jobs: { lead: () => undefined, adopt: () => false } },
    },
    {
      name: "POSIX unreadable table with no matching group",
      error: "no process group",
      pid: 500,
      unreadable: true,
      extra: { processes: async () => null, groupExists: () => false },
    },
    {
      name: "reservation cancelled between spawn and attach",
      error: "cancelled or released before attach",
      cancelFirst: true,
    },
  ])(
    "attach rejects when program may still run uncounted: $name",
    async ({ error, extra, pid, nonLeader, unreadable, cancelFirst }) => {
      const f = hostFixture(extra);
      if (nonLeader) f.rows.push({ ...rowAt(f.rows, 0), pid: 500, parent: 400, group: 400 });
      f.observe(reading, unreadable ? null : f.rows);
      const adm = await f.admit("t-attach", 2, 1);
      if (cancelFirst) await f.cancel("t-attach", adm.id);
      await expect(adm.attach(pid ?? rowAt(f.rows, 0).pid)).rejects.toThrow(error);
      expect(f.runs()).toEqual([]);
      expect(existsSync(f.stateFile)).toBe(false);
    },
  );

  it("attach resolves when already exited, and cancel gives its own answer when in-flight attach rejects", async () => {
    const fEnded = hostFixture({ processes: async () => null, groupExists: () => false });
    fEnded.observe(reading, null);
    const admEnded = await fEnded.admit("t-ended", 2, 1);
    admEnded.exited();
    await expect(admEnded.attach(500)).resolves.toBeUndefined();

    const paused = pausedProcesses(() => [
      { ...rowAt(f.rows, 0), pid: 500, parent: 400, group: 400 },
    ]);
    const f = hostFixture({ processes: paused.processes });
    f.observe(reading, null);
    const adm = await f.admit("t-race", 2, 1);
    const attachP = adm.attach(500);
    await vi.waitFor(() => expect(paused.reads()).toBe(1));
    const cancelP = f.cancel("t-race", adm.id);
    paused.release();
    await expect(attachP).rejects.toThrow("does not lead its own process group");
    await expect(cancelP).rejects.toThrow("has no run");
  });

  it("checkDemand returns ready when only disk-held runs sit ahead and a lower-priority run waits behind", async () => {
    const prio: Record<string, number> = { "task-disk": 0, "task-normal": 2, "task-low": 3 };
    const f = hostFixture({ priority: (taskId) => prio[taskId] });
    f.observe(readingWith(10, 12));
    const blocker = await f.admit("task-run", 5, 2);
    f.line.observeDisk({
      volumes: [
        { freeBytes: 5 * gib, work: false, tasks: ["task-run", "task-disk"] },
        { freeBytes: 50 * gib, work: true, tasks: ["task-normal", "task-low"] },
      ],
    });
    const diskP = f.reserve("task-disk", 1, 1);
    const lowP = f.reserve("task-low", 4, 1);
    expect([f.runOf("task-disk")?.state, f.runOf("task-low")?.state]).toEqual([
      "waiting",
      "waiting",
    ]);
    expect(f.check("task-normal", 1, 1)).toEqual({ admit: true, status: "ready" });
    const normal = await f.admit("task-normal", 1, 1);
    normal.release("done", "left");
    blocker.release("done", "left");
    f.line.dispose();
    await Promise.all([diskP, lowP]);
  });

  it("notifies listeners with the host reservation marked running when a regular run and reservation start together", async () => {
    const seen: { id: string; state: string }[][] = [];
    const f = hostFixture({
      changed: () => seen.push(f.runs().map((r) => ({ id: r.id, state: r.state }))),
    });
    const leader = rowAt(f.rows, 0);
    // Start unread so both wait, then deliver a reading with room for both.
    const claim = await f.claim("task-reg", leader.pid, 2, 1);
    expect(claim.state).toBe("waiting");
    const resP = f.reserve("task-host", 2, 1);
    seen.length = 0;

    f.observe(readingWith(10, 16));
    const adm = unwrapAdmitted(await resP);
    expect(seen.at(-1)).toEqual([
      { id: claim.id, state: "running" },
      { id: adm.id, state: "running" },
    ]);
    adm.release("done", "left");
  });
});
