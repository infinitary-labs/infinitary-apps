import { type ChildProcess, spawn } from "node:child_process";
import { basename } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ProcessReading, readProcesses } from "./processResources";
import { ENDED_AFTER_LIVED_MS, TaskWorkTracker } from "./taskWork";

// INA-7 part 2, "quiet-turn-facts": a wake names the task's programs, their processor
// use, and the last program to end. These tests read this computer's real process table,
// with a task's programs standing for a bench a crewmate started beside its wait loop.

// Slowest case measured live: 1.9 s on this Linux computer; five times that, rounded up to 5 s.
vi.setConfig({ testTimeout: 10_000 });

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

function start(script: string): ChildProcess {
  const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
  children.push(child);
  return child;
}

async function table(owner: ReadonlyMap<number, string>): Promise<ProcessReading[]> {
  const rows = (await readProcesses()) ?? [];
  return rows.filter((row) => owner.has(row.pid));
}

async function goneFrom(owner: ReadonlyMap<number, string>): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if ((await table(owner)).length === 0) return;
    await wait(100);
  }
  throw new Error("the program stayed in the process table");
}

const IDLE = "setInterval(() => {}, 1e6)";
const NAME = basename(process.execPath).slice(0, 15);

describe("TaskWorkTracker", () => {
  it("names the last program that lived a minute and ended, and how long ago", async () => {
    const child = start(IDLE);
    const owner = new Map([[child.pid ?? 0, "task-1"]]);
    const tracker = new TaskWorkTracker();
    await wait(300);
    tracker.update(await table(owner), owner, 0);
    tracker.update(await table(owner), owner, 20 * 60_000);
    expect(tracker.facts("task-1", 20 * 60_000)?.programs).toEqual([NAME]);
    expect(tracker.facts("task-1", 20 * 60_000)?.lastEnded).toBeUndefined();

    child.kill("SIGKILL");
    await goneFrom(owner);
    tracker.update(await table(owner), owner, 21 * 60_000);
    expect(tracker.facts("task-1", 32 * 60_000)?.lastEnded).toEqual({
      name: NAME,
      agoMs: 11 * 60_000,
      livedMs: 20 * 60_000,
    });
  });

  it("does not count a program that lived under a minute, such as a wait loop's sleep", async () => {
    const child = start(IDLE);
    const owner = new Map([[child.pid ?? 0, "task-1"]]);
    const tracker = new TaskWorkTracker();
    await wait(300);
    tracker.update(await table(owner), owner, 0);
    tracker.update(await table(owner), owner, ENDED_AFTER_LIVED_MS - 1);
    child.kill("SIGKILL");
    await goneFrom(owner);
    tracker.update(await table(owner), owner, ENDED_AFTER_LIVED_MS + 30_000);
    expect(tracker.facts("task-1", ENDED_AFTER_LIVED_MS + 30_000)?.lastEnded).toBeUndefined();
  });

  it("reports quiet only after the programs worked, from a program that then idles", async () => {
    const child = start(`const t = Date.now(); while (Date.now() - t < 1500); ${IDLE}`);
    const owner = new Map([[child.pid ?? 0, "task-1"]]);
    const tracker = new TaskWorkTracker();
    tracker.update(await table(owner), owner, 0);
    await wait(600);
    tracker.update(await table(owner), owner, 1_000);
    expect(tracker.facts("task-1", 1_000)?.quietMs).toBe(0);
    expect(tracker.facts("task-1", 1_000)?.cpuCores).toBeGreaterThan(0.05);

    await wait(1_200);
    const idleAt = 11 * 60_000;
    tracker.update(await table(owner), owner, idleAt);
    const facts = tracker.facts("task-1", idleAt);
    expect(facts?.quietMs).toBeGreaterThanOrEqual(10 * 60_000 - 1_000);
    expect(facts?.cpuCores).toBeLessThan(0.05);
  });

  it("says nothing for a task with no program, and keeps its state on an unreadable table", async () => {
    const child = start(IDLE);
    const owner = new Map([[child.pid ?? 0, "task-1"]]);
    const tracker = new TaskWorkTracker();
    expect(tracker.facts("task-1", 0)).toBeUndefined();
    await wait(300);
    tracker.update(await table(owner), owner, 0);
    tracker.update(null, owner, 60_000);
    expect(tracker.facts("task-1", 60_000)?.programs).toEqual([NAME]);
    expect(tracker.facts("task-2", 60_000)).toBeUndefined();
  });
});
