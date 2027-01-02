import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LoadLine } from "./loadLine";
import { processesFromPs } from "./processResources";

// Issue #2993: an oversized new claim must not block a valid follower.
// The process identities are from lineWait.test.ts and lineMoveCard.test.ts;
// the 14-processor busy reading is also used by loadLineOrder.test.ts.
const rows =
  processesFromPs(`  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026
  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026
`) ?? [];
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
const lines: LoadLine[] = [];
afterEach(() => {
  for (const line of lines.splice(0)) line.dispose();
});
function makeLine(folder = scratchDir("processor-claim-")) {
  const line = new LoadLine({
    stateFile: join(folder, "holds.json"),
    now: () => 0,
    processes: async () => rows,
    groupExists: () => true,
  });
  lines.push(line);
  return line;
}
const demand = (cpu: number) => ({ cpu, memoryBytes: 1024 ** 3 });

it("refuses a new claim above 80 percent and starts valid claims beside an active run", async () => {
  const line = makeLine();
  line.observe(reading, rows);
  await expect(line.forTask("first").claim({ pid: 118, demand: demand(12) })).rejects.toThrow(
    "Declare at most 11.2 processors; nothing started.",
  );
  expect(line.snapshot().runs).toEqual([]);
  expect(await line.forTask("first").claim({ pid: 118, demand: demand(4) })).toMatchObject({
    state: "running",
  });
  expect(await line.forTask("second").claim({ pid: 119, demand: demand(3) })).toMatchObject({
    state: "running",
  });
});

it("honors a recorded override for an oversized claim with a fresh reading", async () => {
  const line = new LoadLine({
    stateFile: join(scratchDir("overridden-processor-claim-"), "holds.json"),
    now: () => 0,
    processes: async () => rows,
    groupExists: () => true,
    overridden: (taskId) => taskId === "first",
  });
  lines.push(line);
  line.observe(reading, rows);
  expect(await line.forTask("first").claim({ pid: 118, demand: demand(12) })).toMatchObject({
    state: "running",
  });
  await expect(line.forTask("second").claim({ pid: 119, demand: demand(12) })).rejects.toThrow(
    "Declare at most 11.2 processors",
  );
});

it("honors an override recorded while an oversized claim waits for a reading", async () => {
  let overridden = false;
  const line = new LoadLine({
    stateFile: join(scratchDir("pending-overridden-processor-claim-"), "holds.json"),
    now: () => 0,
    processes: async () => rows,
    groupExists: () => true,
    overridden: (taskId) => taskId === "first" && overridden,
  });
  lines.push(line);
  const claim = () => line.forTask("first").claim({ pid: 118, demand: demand(12) });
  const waiting = await claim();
  expect(waiting).toMatchObject({ state: "waiting", reason: "unavailable" });
  overridden = true;
  line.observe(reading, rows);
  expect(await claim()).toMatchObject({ id: waiting.id, state: "running" });
});

// Task containers are exempt from the processor limit but still follow the line's admission rules.
it("does not refuse an oversized task container with a fresh reading", async () => {
  const line = makeLine();
  line.observe({ ...reading, cpu: { logicalCpus: 2, idleFraction: 0.12 } }, rows);
  expect(
    await line.forTask("first").claim({ pid: 118, demand: demand(2), container: true }),
  ).toMatchObject({ state: "running", container: true, demand: demand(2) });
});

it("keeps an oversized task container in line until a fresh reading", async () => {
  const line = makeLine();
  const claim = () => line.forTask("first").claim({ pid: 118, demand: demand(2), container: true });
  const waiting = await claim();
  expect(waiting).toMatchObject({ state: "waiting", reason: "unavailable", container: true });
  line.observe({ ...reading, cpu: { logicalCpus: 2, idleFraction: 0.12 } }, rows);
  expect(await claim()).toMatchObject({ id: waiting.id, state: "running", container: true });
});

it("does not refuse a restored task container with a pending processor check", async () => {
  const folder = scratchDir("restored-container-processor-claim-");
  const leader = rows[0];
  if (!leader) throw new Error("Recorded process identity missing");
  writeFileSync(
    join(folder, "holds.json"),
    JSON.stringify([
      {
        id: "3f6c1d2e-8a4b-4c5d-9e7f-1a2b3c4d5e6f",
        taskId: "first",
        demand: demand(2),
        pid: leader.pid,
        started: leader.started,
        state: "waiting",
        checkProcessors: true,
        container: true,
      },
    ]),
  );
  const line = makeLine(folder);
  line.observe({ ...reading, cpu: { logicalCpus: 2, idleFraction: 0.12 } }, rows);
  expect(
    await line.forTask("first").claim({ pid: 118, demand: demand(2), container: true }),
  ).toMatchObject({ state: "running", container: true, demand: demand(2) });
});

it("accepts a new claim exactly at the processor limit", async () => {
  const line = makeLine();
  line.observe({ ...reading, cpu: { logicalCpus: 10, idleFraction: 0.9 } }, rows);
  expect(await line.forTask("first").claim({ pid: 118, demand: demand(8) })).toMatchObject({
    state: "running",
  });
});

it("keeps new claims in line without a reading, then refuses only the oversized one", async () => {
  const line = makeLine();
  const oversized = () => line.forTask("first").claim({ pid: 118, demand: demand(12) });
  const fitting = () => line.forTask("second").claim({ pid: 119, demand: demand(4) });
  const first = await oversized();
  const second = await fitting();
  expect(first).toMatchObject({ state: "waiting", reason: "unavailable" });
  expect(second).toMatchObject({ state: "waiting", reason: "unavailable", ahead: 1 });
  expect(line.snapshot().runs.map((run) => run.id)).toEqual([first.id, second.id]);
  line.observe(reading, rows);
  await expect(oversized()).rejects.toThrow("Declare at most 11.2 processors");
  expect(await fitting()).toMatchObject({ id: second.id, state: "running" });
  expect(line.snapshot().runs.map((run) => run.id)).toEqual([second.id]);
});

it("leaves oversized new claims unrestricted with the scheduler off", async () => {
  const line = new LoadLine({
    stateFile: join(scratchDir("processor-claim-off-"), "holds.json"),
    now: () => 0,
    processes: async () => rows,
    groupExists: () => true,
    scheduler: () => false,
  });
  lines.push(line);
  line.observe(reading, rows);
  expect(await line.forTask("first").claim({ pid: 118, demand: demand(12) })).toMatchObject({
    state: "running",
  });
});

it("checks a new unmeasured claim after restoring its waiting hold", async () => {
  const folder = scratchDir("restored-processor-claim-");
  const original = makeLine(folder);
  const first = await original.forTask("first").claim({ pid: 118, demand: demand(12) });
  expect(first).toMatchObject({ state: "waiting", reason: "unavailable" });
  original.dispose();
  const restored = makeLine(folder);
  expect(restored.snapshot().runs).toMatchObject([{ id: first.id, state: "waiting" }]);
  restored.observe(reading, rows);
  await expect(restored.forTask("first").claim({ pid: 118, demand: demand(12) })).rejects.toThrow(
    "Declare at most 11.2 processors",
  );
  expect(restored.snapshot().runs).toEqual([]);
});

it("leaves a previously waiting oversized claim unchanged", async () => {
  const folder = scratchDir("old-processor-claim-");
  const leader = rows[0];
  if (!leader) throw new Error("Recorded process identity missing");
  writeFileSync(
    join(folder, "holds.json"),
    JSON.stringify([
      {
        id: "3f6c1d2e-8a4b-4c5d-9e7f-1a2b3c4d5e6f",
        taskId: "first",
        demand: demand(12),
        pid: leader.pid,
        started: leader.started,
        state: "waiting",
      },
    ]),
  );
  const line = makeLine(folder);
  line.observe({ ...reading, memory: { ...reading.memory, memoryPressure: "critical" } }, rows);
  expect(await line.forTask("first").claim({ pid: 118, demand: demand(12) })).toMatchObject({
    id: "3f6c1d2e-8a4b-4c5d-9e7f-1a2b3c4d5e6f",
    state: "waiting",
  });
  expect(line.snapshot().runs).toHaveLength(1);
});
