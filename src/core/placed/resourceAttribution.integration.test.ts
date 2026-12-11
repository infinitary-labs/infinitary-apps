import { freemem, totalmem } from "node:os";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { readProcessPass } from "./processResources";
import { ResourceSampler } from "./resourceSampler";

it("keeps capacity fresh without reusing a held cold process pass", async () => {
  // The stale-home regression requires a real pass held after it has read the process table.
  const release = deferred<void>();
  const finished = deferred<void>();
  let calls = 0;
  const order: string[] = [];
  const observed: { sequence: number; processes: boolean }[] = [];
  const sampler = new ResourceSampler({
    memory: () => {
      order.push("memory");
      return { totalBytes: totalmem(), freeBytes: freemem() };
    },
    processes: async () => {
      order.push("process");
      calls++;
      const pass = await readProcessPass();
      if (calls === 1) {
        await release.promise;
        finished.resolve();
      }
      return pass;
    },
    observed: (observation, processes) => {
      observed.push({ sequence: observation.sequence, processes: processes !== null });
    },
  });
  try {
    const first = await sampler.read();
    expect(first).toMatchObject({ status: "sampled", processes: { status: "unknown" } });
    expect(observed).toEqual([{ sequence: first.sequence, processes: false }]);
    expect(order.slice(0, 2)).toEqual(["memory", "process"]);
    const second = await sampler.read();
    expect(second).toMatchObject({ status: "sampled", processes: { status: "unknown" } });
    expect(second.sequence).toBeGreaterThan(first.sequence);
    expect(calls).toBe(1);
    release.resolve();
    await finished.promise;
    await nextTurn();
    expect(observed).toHaveLength(2);
    const third = await sampler.read();
    expect(third.status).toBe("sampled");
    expect(third.sequence).toBeGreaterThan(second.sequence);
    expect(calls).toBeGreaterThan(1);
  } finally {
    release.resolve();
    sampler.dispose();
  }
});

it("starts memory while optional folder attribution remains held", async () => {
  // The stale-home regression must not let working-folder attribution delay capacity.
  const release = deferred<void>();
  let memoryReads = 0;
  let folderReads = 0;
  const sampler = new ResourceSampler({
    memory: () => {
      memoryReads++;
      return { totalBytes: totalmem(), freeBytes: freemem() };
    },
    processes: readProcessPass,
    folderAttribution: async () => {
      folderReads++;
      await release.promise;
      return new Map();
    },
  });
  try {
    const first = await sampler.read();
    expect(first.status).toBe("sampled");
    expect(memoryReads).toBeGreaterThanOrEqual(1);
    expect(folderReads).toBe(1);
    const firstMemoryReads = memoryReads;
    const second = await sampler.read();
    expect(second.status).toBe("sampled");
    expect(second.sequence).toBeGreaterThan(first.sequence);
    expect(memoryReads).toBeGreaterThan(firstMemoryReads);
    expect(folderReads).toBe(1);
  } finally {
    release.resolve();
    sampler.dispose();
  }
});

it("reports the first timely cold process pass when the second stays held", async () => {
  const release = deferred<void>();
  let calls = 0;
  const sampler = new ResourceSampler({
    memory: () => ({ totalBytes: totalmem(), freeBytes: freemem() }),
    processes: async () => {
      calls++;
      if (calls === 2) await release.promise;
      return readProcessPass();
    },
  });
  try {
    const reading = await sampler.read();
    expect(calls).toBe(2);
    if (reading.status !== "sampled" || reading.processes?.status !== "sampled")
      throw new Error("Process use is unavailable");
    expect(reading.processes.other.cpuCores).toBeUndefined();
  } finally {
    release.resolve();
    sampler.dispose();
  }
});
