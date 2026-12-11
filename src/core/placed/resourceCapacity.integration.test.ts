import { freemem, totalmem } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { expect, it } from "vitest";
import { ComputerResources } from "./computerResources";
import { readProcessPass } from "./processResources";
import { ResourceSampler } from "./resourceSampler";

it("keeps process reporting when a real cold pass arrives after one second", async () => {
  let passes = 0;
  const sampler = new ResourceSampler({
    memory: () => ({ totalBytes: totalmem(), freeBytes: freemem() }),
    processes: async () => {
      const pass = await readProcessPass();
      if (++passes === 1) await wait(1_100);
      return pass;
    },
  });
  try {
    const observation = await sampler.read();
    expect(observation.status).toBe("sampled");
    if (observation.status !== "sampled") throw new Error("Resource observation unavailable");
    expect(observation.processes?.status).toBe("sampled");
  } finally {
    sampler.dispose();
  }
}, 15_000);

it("keeps home capacity fresh while process attribution is held (stale home regression)", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let passes = 0;
  const sampler = new ResourceSampler({
    memory: () => ({ totalBytes: totalmem(), freeBytes: freemem() }),
    processes: async () => {
      const pass = await readProcessPass();
      if (++passes === 2) await held;
      return pass;
    },
  });
  const resources = new ComputerResources({
    local: sampler,
    work: {
      ask: async () => undefined,
      inReach: () => false,
      version: () => undefined,
      onWorkDevice: () => () => {},
    },
  });
  try {
    const first = await resources.refresh(null);
    expect(first.status).toBe("fresh");
    const second = await resources.refresh(null);
    expect(second.status).toBe("fresh");
    if (first.status === "fresh" && second.status === "fresh") {
      expect(second.observation.sequence).toBeGreaterThan(first.observation.sequence);
    }
  } finally {
    release();
    resources.dispose();
    sampler.dispose();
  }
}, 15_000);
