import { PROTOCOL_VERSION } from "@shared/ipc";
import type { FseventsdReading, ResourceObservation } from "@shared/resources";
import { panelComputerResources, RESOURCE_ORDER } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { ComputerResources } from "./computerResources";
import { ResourceSampler } from "./resourceSampler";
import type { WorkDevices } from "./workDevices";

/**
 * The captain's ruling on the automatic file change service restart: while the
 * Computer cleanup runbook is off, Infinitary does not check fseventsd at all,
 * on this Mac or any computer that runs work. The reading is the 75 GB one the
 * restart card was built from.
 */
const daemon: FseventsdReading = {
  pid: 4487,
  started: Date.parse("2026-11-23T20:00:00Z"),
  footprintBytes: 75 * 1024 ** 3,
  compressedBytes: 63 * 1024 ** 3,
  cpuPercent: 51,
};

let sequence = 0;
function sampled(fseventsd?: FseventsdReading): ResourceObservation {
  return {
    epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
    sequence: ++sequence,
    status: "sampled",
    sampleMs: 250,
    cpu: { logicalCpus: 10, idleFraction: 0.4 },
    memory: { totalBytes: 25_769_803_776, freeBytes: 2 * 1024 ** 3 },
    ...(fseventsd ? { fseventsd } : {}),
  };
}

function resourcesFor(watched: boolean, changes: string[]) {
  const localAsks: unknown[] = [];
  const workAsks: unknown[][] = [];
  const resources = new ComputerResources({
    local: {
      read: async (_receipt, only) => {
        localAsks.push(only);
        return sampled(only?.fseventsd === false ? undefined : daemon);
      },
    },
    work: {
      ask: async (_id: string, channel: string, args: unknown[]) => {
        expect(channel).toBe(RESOURCE_ORDER);
        workAsks.push(args);
        // A computer built before the skip reads the service whatever it is asked.
        return sampled(args[1] === undefined || !changes.length ? daemon : undefined);
      },
      inReach: () => true,
      version: () => ({ contract: PROTOCOL_VERSION, changes }),
      onWorkDevice: () => () => {},
    } as unknown as WorkDevices,
    now: () => 1_000,
    fseventsd: () => watched,
  });
  return { resources, localAsks, workAsks };
}

function daemonOf(reading: Awaited<ReturnType<ComputerResources["refresh"]>>) {
  return reading.status === "fresh" ? reading.observation.fseventsd : "not fresh";
}

describe("the file change service reading follows Computer cleanup", () => {
  it("reads it on every computer while the watch is offered", async () => {
    const { resources, localAsks, workAsks } = resourcesFor(true, [
      "resource-read-without-fseventsd",
    ]);
    expect(daemonOf(await resources.refresh(null))).toEqual(daemon);
    expect(daemonOf(await resources.refresh("work-mac"))).toEqual(daemon);
    expect(localAsks).toEqual([undefined]);
    expect(workAsks).toEqual([[]]);
    resources.dispose();
  });

  it("asks no computer to read it while the watch is off", async () => {
    const { resources, localAsks, workAsks } = resourcesFor(false, [
      "resource-read-without-fseventsd",
    ]);
    expect(daemonOf(await resources.refresh(null))).toBeUndefined();
    expect(daemonOf(await resources.refresh("work-mac"))).toBeUndefined();
    expect(localAsks).toEqual([{ fseventsd: false }]);
    expect(workAsks).toEqual([[null, { fseventsd: false }]]);
    resources.dispose();
  });

  it("drops an older computer's reading while the watch is off", async () => {
    const { resources, workAsks } = resourcesFor(false, []);
    expect(daemonOf(await resources.refresh("older-mac"))).toBeUndefined();
    expect(workAsks).toEqual([[]]);
    resources.dispose();
  });
});

/** Each computer's GPU reaches panels through the shared reading, from the home's own sampler and from a paired work computer's reply. */
describe("the shared reading carries graphics", () => {
  const gpu = {
    utilization: 0.34,
    memoryUsedBytes: 3100 * 1024 ** 2,
    memoryTotalBytes: 24564 * 1024 ** 2,
  };
  const sampler = (gpus: () => Promise<never[] | (typeof gpu)[]>) => {
    let idle = 10;
    let clock = 0;
    return new ResourceSampler({
      memory: () => ({
        totalBytes: 8 * 1024 ** 3,
        freeBytes: 2 * 1024 ** 3,
        availableBytes: 3 * 1024 ** 3,
      }),
      gpus,
      cpus: () => [
        { model: "t", speed: 1, times: { user: 1, nice: 0, sys: 1, idle: idle++, irq: 0 } },
      ],
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
  };
  /** The work computer answers from a real sampler of its own, through the same order the home asks. */
  const home = (gpus: () => Promise<never[] | (typeof gpu)[]>) => {
    const helper = sampler(gpus);
    return new ComputerResources({
      local: sampler(gpus),
      work: {
        ask: async (_id: string, channel: string) => {
          expect(channel).toBe(RESOURCE_ORDER);
          return JSON.parse(JSON.stringify(await helper.read()));
        },
        inReach: () => true,
        version: () => ({ contract: PROTOCOL_VERSION, changes: [] }),
        onWorkDevice: () => () => {},
      } as unknown as WorkDevices,
      now: () => 1_000,
    });
  };

  it("hands a panel the home's and a work computer's devices", async () => {
    const resources = home(async () => [gpu]);
    // Lets the first probe complete, so a later sample can carry its reading.
    await resources.refresh(null);
    await resources.refresh("work");
    const view = {
      computers: [
        { computerId: null, label: "home", reading: await resources.refresh(null) },
        { computerId: "work", label: "work", reading: await resources.refresh("work") },
      ],
    };
    const gpusOf = panelComputerResources(view).computers.map(({ reading }) =>
      reading.status === "fresh" ? reading.observation.gpus : "not fresh",
    );
    expect(gpusOf).toEqual([[gpu], [gpu]]);
    resources.dispose();
  });

  it("keeps CPU and RAM readable when the home's GPU query fails", async () => {
    const resources = home(async () => Promise.reject(new Error("driver")));
    for (const computer of [null, "work"]) {
      await resources.refresh(computer);
      const reading = await resources.refresh(computer);
      expect(reading).toMatchObject({ status: "fresh", memoryUsedBytes: 5 * 1024 ** 3 });
      expect(reading.status === "fresh" && reading.observation).not.toHaveProperty("gpus");
    }
    resources.dispose();
  });

  it("drops a graphics reading once its own age passes the window, keeping fresh CPU and RAM", async () => {
    let clock = 1_000;
    const resources = new ComputerResources({
      local: {
        read: async () => ({ ...sampled(), gpus: [gpu], gpuAgeMs: 6_000 }),
      },
      work: {
        inReach: () => true,
        version: () => ({ contract: PROTOCOL_VERSION, changes: [] }),
        onWorkDevice: () => () => {},
      } as unknown as WorkDevices,
      now: () => clock,
    });
    const gpusAt = async (later: number) => {
      clock = 1_000 + later;
      const reading = resources.read(null);
      return reading.status === "fresh"
        ? { gpus: reading.observation.gpus, ageMs: reading.ageMs }
        : reading;
    };
    await resources.refresh(null);
    // 6 s old when published, 3 s since the ask: within the 10 s window.
    expect(await gpusAt(3_000)).toEqual({ gpus: [gpu], ageMs: 3_000 });
    // CPU and RAM are 5 s old and fresh; the graphics reading is 11 s old and goes.
    expect(await gpusAt(5_000)).toEqual({ gpus: undefined, ageMs: 5_000 });
    resources.dispose();
  });
});
